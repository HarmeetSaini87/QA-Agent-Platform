# Recorder & Resolution Maturation — Master Roadmap ("Universal Recorder")

**Status:** Roadmap / decomposition (NOT yet specced or approved for implementation)
**Created:** 2026-06-25
**Owner:** Harmeet Saini
**Rule:** Each Workstream (WS) gets its own brainstorm → design spec → implementation plan → build cycle. This file is the durable index so nothing is lost across sessions/context. Do NOT implement from this file.

---

## Goal & honest ceiling

Make the Recorder + locator-resolution engine reliable across **any tech stack / development pattern**, so recorded steps and locators rarely fail at execution — and when they genuinely can't resolve, they **never halt the run**: they mark the locator/step *unverified* and raise a **Healing Proposal** for human approve → promote-to-primary (flow already exists).

**Realistic recovery ceiling: ~97–99%, NOT 100%.** No recorder (Mabl, Testim, Functionize, Playwright) hits 100%, because when an element's *meaning* changes (Save→Submit) no tool resolves it without a human. The USP is: *deterministic-first, AI-verified-not-trusted, never silently wrong, never halts, fails with precise diagnosis.*

## Core principles (apply to every WS)

1. **Generate-many → verify-unique → record-time self-replay → rank.** Prove every stored locator resolves to exactly ONE node = the recorded element, at capture time. Drop anything that doesn't.
2. **Stack detection tunes ranking only — never a hard code branch.** Unknown/future frameworks degrade gracefully to universal strategies. (Current `bestSelector()` is full of hard branches = the "treadmill"; this reverses that.)
3. **Nothing halts execution.** Unresolved/unverified → `HealingProposal` (pending-review) → existing approve/promote flow.
4. **AI/Vision never act directly.** They only *propose* a locator that must pass the deterministic uniqueness + interaction-type gate before being stored as a proposal. = anti-hallucination guarantee.
5. **Interaction-type compatibility is mandatory.** FILL→fillable, CLICK→clickable, SELECT→selectable. A heal/candidate of the wrong class is rejected before scoring.

---

## Existing baseline (do NOT rebuild — feed it better data)

- **Recorder:** Chrome MV3 extension `recorder-extension/content_script.js` → `RecorderEvent` → `src/utils/recorderParser.ts` → `ScriptStep` + auto-created `Locator`.
- **Capture meta:** `buildStepMeta()` emits `healingProfile` (fingerprint), `alternatives[]` (ranked w/ confidence), `importanceScore`, `pageKey`.
- **Heal cascade (in generated spec, `codegenGenerator.ts`):**
  - T1 primary `bestSelector()` (11-step, but hard-coded per-framework branches).
  - T2 verified `alternatives[]` tried in order.
  - T3 similarity: DOM scan → `POST /api/heal` → `healingEngine.scoreCandidates` (9-dim weighted, max 49→100). score≥75 auto-apply (+ backfill); else `HealingProposal` pending-review.
  - T4 in-run human review (`pending-heal.json` / `heal-respond`).
- **Proposals:** `/api/proposals`, `/api/proposals/:id/review` → approved (promote to primary + backfill) / approved-temporary (add alternative) / rejected. Locator Health tab surfaces these.

### Confirmed defects (evidence-based, not hypothetical)
- **D1 — Wrong-element heal:** `FILL Username → #btn-normal` accepted at confidence 50 (healing-log.ndjson). Cause: `scoreCandidate()` has **no interaction-type gate**; a FILL's input-fingerprint can score against a `<button>`.
- **D2 — False-confidence floor:** `TYPE_CONFIDENCE_FLOOR` in `healing.routes.ts:29-33` **raises** weak matches up to a floor (`css:50`) then writes them as proposals — manufacturing acceptable-looking bad heals.
- **D3 — Capture precision:** recorder captured `GatewayID` but real DOM had `GateWayID` (casing) — capture-time precision/uniqueness not verified.
- **D4 — Weak DOM scanner:** `__qaDomScan` (`healingEngine.ts:205`) uses fixed `INTERACTIVE` selector, caps 500 nodes, **no shadow DOM, no iframes**, nth-child CSS only.

---

## Workstreams

| WS | Name | Fixes | Primary files | Size |
|----|------|-------|---------------|------|
| **WS-1** | Capture Core Overhaul (generate+verify+self-replay; remove hard branches) | "fails on many sites", dead fallbacks, D3 | `content_script.js` `bestSelector()`/`buildAlternatives()` | L |
| **WS-2** | Heal-Safety Guards (interaction-type gate; fix false floor; uniqueness re-verify before accept) | D1, D2 | `healingEngine.ts`, `healing.routes.ts` | S |
| **WS-3** | Tech-Stack / DOM-Pattern Engine (shadow pierce, iframe frame-context, body-portal, virtualized-grid relational anchors); ranking hints | generalization to any/future stack | new module + `content_script.js` | M |
| **WS-4** | Keyword Intelligence + Custom Keywords (recorder emits semantically-correct keyword; widget detection; extensible keywords) | "correct keyword is a must" | `content_script.js` detection → `recorderParser.ts` `EVENT_TO_KEYWORD` → `keywords.json` | M |
| **WS-5** | AI (T4-LLM) + Vision (T5) Escalation Tiers (feed same proposal flow; verification gate) | "never gives up" top layer | codegen heal cascade + `nlProvider` | M |
| **WS-6** | DOM Scanner Overhaul (shadow/iframe traversal; smart unbounded harvest; interaction-type tagging; better selector synthesis) | D4; candidate source for T3/AI/Vision | `__qaDomScan` in `healingEngine.ts` (extract to module) | M |

---

## Widget Capture Catalog (WS-1 + WS-4 — parked requirements)

Universal, implementation-agnostic capture for common composite widgets. Each needs: (a) correct keyword detection, (b) robust locator on the *value-holder* (not just the clickable wrapper), (c) correct interaction class.

- **Date pickers — MANY families, capture all:** native `input[type=date]`; masked text inputs (`__/__/____`); PrimeNG `p-calendar`; Angular Material `mat-datepicker`; jQuery UI datepicker; React-datepicker; Ant `DatePicker`; Bootstrap datepicker; Flatpickr; Kendo. Note: **interaction class varies** — type-into vs click-a-day-cell-in-popup. Detection must choose FILL vs CLICK-cell accordingly, and the popup is often a **body-level portal** (ties to WS-3 portal handling). N2b already drops the mask placeholder — generalize, don't hard-code per library.
- **Dropdowns/combobox:** native `select`, PrimeNG `p-dropdown`, Material `mat-select`, Ant `Select`, React-select (portal options). Already partly handled (`combobox:`/`combobox-ph:` + N15).
- **File upload:** `input[type=file]`, custom drop zones, FILE CHOOSER.
- **Toggles/switches/checkbox:** `[role=switch]`, custom toggles vs native checkbox.
- **Autocomplete / typeahead, multiselect chips, rich-text editors, sliders, star ratings** — later candidates.

This catalog is the concrete acceptance surface for WS-1/WS-4. Phase 1/2 specs pick from it.

## Phasing (each phase = own brainstorm + spec + plan)

- **Phase 0 — Foundation & Safety (quick, low risk):** WS-2 + the interaction-type-tagging slice of WS-6 that WS-2 depends on. Fixes D1/D2 immediately, makes every later tier safe.
- **Phase 1 — Capture Reliability (treadmill killer):** WS-1 + WS-3 + WS-6 (full). These three share the structural-traversal foundation (shadow/iframe/portal/grid), so they ship together. Biggest reliability jump.
- **Phase 2 — Semantic Correctness:** WS-4 keyword intelligence + custom keywords.
- **Phase 3 — Never-Give-Up Layer:** WS-5 AI + Vision tiers with verification gate.

**Next action:** deep-brainstorm + write the Phase 0 design spec.

---

## Impact Analysis (cross-subsystem — per project pre-change protocol)

The Locator Repo (`LOCATORS` store) is consumed by **12 modules**: `codegenGenerator.ts`, `debugger.routes.ts`, `healing.routes.ts`, `scripts.routes.ts`, `recorder.routes.ts`, `projects.routes.ts`, `visual.routes.ts`, `nlStore.ts`, `recorderParser.ts`, `run-spawner.ts`, `seed.ts`, `server.ts`. Anything WS-1/WS-3/WS-4 change about *what gets stored* has wide blast radius.

### ⭐ Cross-cutting constraint #1 — ONE shared Locator Grammar
Today the locator contract is implicit: a `selector` string + a `selectorType` enum (`css|xpath|id|name|text|testid|role|label|placeholder|nth|last`). **Five subsystems must agree on this grammar:**
1. Recorder (`content_script.js`) — *emits* it
2. Locator Repo (`types.ts` `Locator.selectorType`) — *stores* it
3. Codegen (`__buildLoc` in `codegenGenerator.ts`) — *compiles* it to a Playwright locator
4. Step Debugger (`debugger.routes.ts` live runner) — *executes* it interactively
5. Healer + DOM Scanner (`healingEngine.ts` `pickBestSelector`/`mapSelectorType`) — *produces* it

**Hard rule:** If WS-1/WS-3 introduce a new strategy (relational anchor, shadow-pierce path, portal hint, scoped `:has-text` CSS, AI/vision pseudo-locator), it MUST be added to ALL FIVE places in the same change. A locator the recorder stores but codegen/debugger cannot execute is **worse than today** — it looks valid in the repo and fails 100% at run. → Each phase spec begins by extending this grammar contract first.

### Step Debugger (`debugger.routes.ts`, `15-debugger.js`, `debugger-engine/`)
- **What it does today:** runs steps interactively; "patch step" lets a human fix a locator live → writes new selector back to the Locator Repo (`upsert(LOCATORS)`) + updates the step + audit-logs `LOCATOR_UPDATED`. Shares the heal-gate payload (`locator`/`locatorType`/`frameContext`).
- **Impact:** must execute every new locator grammar from WS-1/WS-3 (constraint #1). WS-4 new keywords must be runnable by the debugger's per-keyword dispatch, not just codegen. WS-2's interaction-type gate should also apply to debugger-applied locators so a human can't patch a FILL onto a button either. **No schema break** — debugger reads `step.locatorId` + repo entry; additive fields are safe.

### Locator Repo (`LOCATORS` store, `types.ts`)
- **Additive = safe:** new `Locator` fields (e.g. relational-anchor metadata, captured screenshot ref, stack fingerprint, more `alternatives`) don't break existing readers.
- **Breaking = needs care:** changing semantics of `selector`/`selectorType`, or the `alternatives[]` shape, touches all 12 consumers. New `selectorType` enum values require the `mapSelectorType()` map + codegen dispatch + debugger runner updates.
- **Backfill fan-out:** `backfillScriptsAndFunctions(locatorId, …)` already propagates a promoted selector to **every script and function** referencing that locatorId. WS-2/WS-5 changes to *what gets auto-applied* directly change what fans out — keep the type-gate + uniqueness check BEFORE any auto-apply/backfill.

### Codegen (`codegenGenerator.ts`)
- `__buildLoc` + the T2/T3 heal blocks + per-keyword dispatch are generated as strings into the spec. New grammar/keywords/tiers (WS-1,3,4,5) all land here. WS-5 adds T4-LLM/T5-vision tiers into this cascade — must remain non-blocking (proposal on fail, never throw).

### Scripts & Functions (`scripts.routes.ts`, FUNCTIONS)
- Reference locators by `locatorId`; consume `ScriptStep.locator/locatorType/keyword`. WS-4 keyword changes alter stored `keyword` values → ensure `keywords.json` stays source of truth and existing saved scripts keep resolving (no silent keyword renames of historical steps).

### Healing / Proposals / Locator Health (`healing.routes.ts`, Locator Health tab)
- WS-2 changes scoring + removes the false floor → fewer but *correct* proposals. WS-5 routes AI/vision results through the SAME `HealingProposal` pipeline (don't fork it). Locator Health tab is a LIVE feature — must keep rendering `healingStats` + proposals.

### NL Aliases (`nlStore.ts`) & Visual (`visual.routes.ts`)
- `nlStore` keys NL nicknames to locators — additive, low risk. `visual.routes.ts` also imports `scoreCandidates`/`T3_AUTO_THRESHOLD` — WS-2 scoring changes affect it; verify VRT-driven heals too.

### ⭐ Cross-cutting constraint #2 — Step Normalizer "N-Rules" (`recorderParser.ts` `normalizeRecordedSteps`)
Current rule set = **N1–N16** (+ sub-rules N2a/N2b/N2c, N5b). These run once on Stop-Recording to strip recorder noise (dup clicks, pre-fill clicks, dual-emit, double-submit, combobox collapse, etc.). They are **order-sensitive** (e.g. N14 runs after N9/N11, before N13 renumber) and **key on `keyword`, `locatorType`, and locator string prefixes** (`combobox:`, `combobox-ph:`, `option:`, `alert:`).

**Why this is high-impact for the initiative:**
- **N9/N11 (dual-locator collapse)** assume the recorder emits TWO locators per physical action (XPath + friendly) and keep the non-XPath. **WS-1 generate+verify+self-replay changes how many/what locators are emitted per action** → can make dual-emit stop happening (N9/N11 no-op, harmless) OR emit a new pairing they mis-collapse (drops a real step = "step not working"). Must re-validate N9/N11 against WS-1 output.
- **N15/N16** parse locator prefixes to fold `combobox:`+`option:` → COMBOBOX SELECT and to dedupe aria-label XPaths. **Any new grammar prefix (WS-1/WS-3) or new keyword (WS-4) can break these** silently. New prefixes must be taught to N15/N16 (or N-rules generalized).
- **N2a/N2b/N2c** are PrimeNG-specific hard-coded noise drops — the same per-framework "treadmill". **WS-3 should generalize these into pattern-engine-driven detection**; until then, do NOT remove them (comment-out rule, CRITICAL RULE §6).
- **New event types / keywords (WS-4) likely need NEW N-rules** — e.g. a new widget interaction that emits its own click→action dual pattern, or a custom keyword that produces collapsible bursts. Expect to **append N17+** per phase, placed carefully in the ordered pipeline.

**Hard rule:** every phase that changes captured events, keywords, or locator grammar MUST include an N-rule review: (a) which existing N-rules' assumptions change, (b) which new N-rules are needed, (c) re-validate ordering. Treat the N-rule pipeline as part of the capture contract, not an afterthought.

### Regression guardrails (per protocol §4)
- Before WS-2 ships: capture current `data/healing-log.ndjson` + a sample of passing recorded scripts as a baseline; re-run them after the type-gate to confirm we don't *reject* heals that were correctly succeeding.
- Never modify passing specs in `tests/codegen/` (CRITICAL RULE #2).

---

## Open questions to resolve per phase (placeholder — fill during each phase's brainstorm)
- Phase 0: exact interaction-type taxonomy (fillable/clickable/selectable/uploadable/togglable…); what replaces the floor (hard reject vs lower-confidence proposal); re-verify mechanism in spec runtime.
- Phase 1: shadow-DOM pierce strategy (composedPath at capture vs deep-query at heal); relational-anchor schema; self-replay perf budget (two-phase sync/idle split).
- Phase 2: keyword↔widget mapping table; custom-keyword authoring UX + `keywords.json` schema impact.
- Phase 3: AI/vision provider (reuse `nlProvider` vs on-prem); screenshot capture + storage budget; cost/latency controls.
