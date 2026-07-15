# Phase 0 — Heal-Safety Guards + Candidate Type-Tagging + Debugger Keyword-Edit

**Status:** Design spec (approved decisions captured; pending user review before implementation plan)
**Created:** 2026-06-25
**Part of:** [Recorder & Resolution Maturation Roadmap](2026-06-25-recorder-maturation-roadmap.md) — Phase 0 (WS-2 + WS-6 slice + small debugger enhancement)
**Rule:** Do NOT implement until this spec is user-reviewed and an implementation plan is written.

---

## 1. Goal

Stop the self-healer (and the human debugger) from binding an action to the wrong kind of element, and stop weak heals from looking trustworthy. Three confirmed defects:

- **D1 — wrong-element heal:** `FILL Username → #btn-normal` accepted (healing-log.ndjson). `scoreCandidate()` has no interaction-type gate, so a FILL's input-fingerprint can score against a `<button>`.
- **D2 — false-confidence floor:** `TYPE_CONFIDENCE_FLOOR` (`healing.routes.ts:29-33`) raises weak scores to a floor (`css:50`) then writes them as proposals — manufacturing acceptable-looking bad heals.
- **D4 (slice) — untyped DOM candidates:** `__qaDomScan` does not tag candidates with what they can be used for, so the gate has no data.

Plus a user-requested debugger enhancement: let end users **edit the keyword** live (not just the locator), auto-persisting to the test script, with the same type-gate as a warning.

## 2. Locked decisions

| Decision | Choice |
|---|---|
| Weak but type-compatible match (D2) | **Propose, never auto-apply.** Remove floor inflation. Auto-apply only at genuine raw score ≥75 AND type-compatible AND unique re-verify. Else → `HealingProposal pending-review`. |
| Type-INcompatible match | **Hard reject** before scoring (automated path). |
| Debugger human patch with mismatch | **Warn but allow.** Hard-block stays for automated heals only. |
| Keyword editing in debugger | **Included in Phase 0.** Persists to script only (keyword lives on `ScriptStep`, not `Locator`). |
| Unknown keyword / assert / no-locator keyword | **Relaxed (no gate)** — never over-reject. |

## 3. Locator Grammar impact (constraint #1)

Phase 0 introduces **no new `selectorType`**. Only an **additive** field `interactionClasses: string[]` on `DomCandidate`. Codegen/debugger/repo execute the same grammar as today. Low blast radius.

## 4. N-Rule impact (constraint #2)

**None.** Phase 0 changes nothing in record-time capture, event types, or the locator strings emitted. The N1–N16 pipeline is untouched.

## 5. Components

### 5.1 `src/utils/interactionType.ts` (NEW — pure module, no DOM/HTTP)

Mirrors the `flakinessEngine` purity rule (no DB/HTTP/Playwright). Single source of truth for the taxonomy, consumed by `healingEngine` (server) and mirrored into the browser scanner.

**Interaction classes:** `fillable | clickable | selectable | checkable`. (`assertable` = relaxed/no-gate, represented as `null` required-class.)

**Keyword → required class** (`KEYWORD_INTERACTION`):
- `fillable`: FILL, UPLOAD FILE, FILE CHOOSER
- `clickable`: CLICK, DBLCLICK, RIGHT CLICK, HOVER, DRAG DROP, FOCUS
- `selectable`: SELECT, COMBOBOX SELECT
- `checkable`: CHECK, UNCHECK
- `fillable|clickable` (either accepted): **DATE PICKER** (typed inputs vs click-a-day-cell popups — see widget catalog)
- **relaxed (no gate, returns true):** all ASSERT *, GOTO, PRESS KEY, SCROLL TO, CLICK AT COORDS, CANVAS DRAG, SWITCH FRAME/MAIN, ACCEPT/DISMISS *, HANDLE PROMPT, RF PAN, RF DROP NODE, and any keyword not in the map.

**Element → `interactionClasses`** (`classifyElement(tagInfo)`), permissive union:
- `fillable`: `input` of text-like type (text/email/password/search/tel/url/number/date/datetime-local/month/week/time) · `textarea` · `[contenteditable]` · `input[type=file]`
- `clickable`: `button` · `a[href]` · `[role=button|link|menuitem|tab]` · `input[type=button|submit|reset|image]` · `summary` · `label[for]` · `[onclick]` · `[tabindex]`
- `selectable`: `select` · `[role=combobox|listbox]`
- `checkable`: `input[type=checkbox|radio]` · `[role=checkbox|radio|switch]`

**`isCompatible(keyword, candidateClasses): boolean`**
- Required class `null` (relaxed) → `true`.
- Required class with `|` (DATE PICKER) → true if candidate has ANY of them.
- Otherwise → true if `candidateClasses` includes the required class.

**Asymmetry (anti-over-rejection):** the gate's teeth are on `fillable / selectable / checkable` (where wrong binds are dangerous, e.g. FILL→button). `clickable` is intentionally broad/lenient because almost any element can legitimately be clicked. This avoids rejecting valid clicks — the real risk of over-gating.

### 5.2 DOM scanner tagging — `__qaDomScan` (`healingEngine.ts` `DOM_SCANNER_IIFE`)

Add per-candidate `interactionClasses` using the browser-side mirror of `classifyElement`. Additive only; existing fields unchanged. (Mirror logic kept byte-aligned with `interactionType.ts` via a shared comment marker; future WS-6 work extracts the scanner to its own module.)

### 5.3 `scoreCandidate` / `scoreCandidates` gate (`healingEngine.ts`)

- New optional param `keyword?: string`.
- Before scoring a candidate, call `isCompatible(keyword, candidate.interactionClasses)`. If false → **skip** (do not score, do not return). If `keyword` undefined or relaxed → score all (current behaviour preserved).
- Remove no other scoring logic. Output shape (`ScoredCandidate`) unchanged.

### 5.4 `/api/heal` (`healing.routes.ts`)

- Read `keyword` from request body (already sent by codegen — confirm and wire).
- Pass `keyword` into `scoreCandidates`.
- **Remove** the `TYPE_CONFIDENCE_FLOOR` block (D2). Score is the honest normalized value.
- `autoApply` = `best.score >= T3_AUTO_THRESHOLD (75)` **only**. (No floor lift.)
- If no compatible candidate remains → `404 { error, triedTiers, reason }` (diagnosis payload) so the spec can mark the step *unverified* with a clear reason.
- Proposal creation path unchanged (still writes `HealingProposal pending-review` for sub-75).

### 5.5 Spec-runtime uniqueness re-verify (`codegenGenerator.ts` T3 block)

Before a healed selector is used/auto-applied, the generated spec re-resolves it and requires `count === 1` and visible. If not unique/visible → treat as heal-miss → proposal + continue (never throw, never halt). (Builds on the existing `isVisible` check in the T2 block.)

### 5.6 Debugger `patch-step` (`debugger.routes.ts`) — keyword-edit + gate warning

**Existing (unchanged):** locator/locatorType edits → Locator Repo + script; value/frameContext → script.

**New (server side):**
- Accept `keyword?: string` in the request body.
- Validate against `keywords.json` (source of truth, via new `keywordRegistry.ts` util). Unknown keyword → `400 { error }`.
- If `keyword` provided → set `step.keyword`, persist via existing `upsert(SCRIPTS)`. **Not** written to Locator Repo (keyword is step-scoped).
- **Value guard (server-knowable):** if the effective keyword (`keyword ?? step.keyword`) needs a value (`keywordNeedsValue`) and the step has none → return `{ ok: true, warning }`.
- Audit: extend the `SCRIPT_UPDATED` detail to note keyword change when applicable.

**Note — why the element-class gate is client-side:** the `patch-step` route only stores strings; it has **no live DOM** to classify the assigned element against. The element being assigned lives in the browser inspector. So the *interaction-class* mismatch warning (e.g. FILL→button) is produced **client-side** in `15-debugger.js` (§5.7) using the browser mirror of `classifyElement`, where the element is actually known. Server handles keyword-validity + value-needs; client handles element-class. Both are warn-but-allow.

### 5.7 Frontend `15-debugger.js`

- Add a **keyword dropdown** to the step-patch UI that **reuses the exact same control as the Test Script add/edit page** — do NOT build a new one or hardcode the list:
  - Source the option HTML from the existing **`_kwOptionsScriptHtml`** used by the script editor ([09-scripts.js:693](../../src/ui/public/js/09-scripts.js#L693)): `<select class="fm-select se-step-kw-select" onchange="scriptStepKwChange(this)">${_kwOptionsScriptHtml}</select>`.
  - Same `.fm-select` styling, same keyword list (built from `keywords.json`), same change-handler pattern → consistent UX between the Script editor and the Debugger. If `_kwOptionsScriptHtml` is not in scope for `15-debugger.js`, expose it via the shared module/global it already lives in rather than duplicating.
- Pre-select the step's current keyword in the dropdown.
- Send `keyword` in the `patch-step` POST.
- **Element-class gate warning (client-side):** when the user assigns/changes the locator element or changes the keyword, classify the element with a browser mirror of `classifyElement` and, if `isCompatible(effectiveKeyword, classes)` is false, show a non-blocking warning ("FILL expects a fillable field; selected element is a button"). Allow save anyway.
- Surface the server-returned `warning` (value-needs) to the user as well.

## 6. Data flow

```
Run step (keyword K) → T1 primary fail → T2 alts fail
→ T3: __qaDomScan() [now tags interactionClasses]
→ POST /api/heal {keyword:K, profile, candidates}
→ scoreCandidates filters out class-incompatible candidates
→ best (honest score, no floor)
     ├─ score≥75 & unique re-verify → auto-apply + backfill
     └─ else → HealingProposal(pending-review)   ← never halts
→ no compatible candidate → 404 diagnosis → step marked unverified + proposal
```

Debugger: human edits keyword/locator → patch-step validates keyword vs keywords.json → type-gate (warn) → save to script (+repo for locator) → response carries any warning.

## 7. Error handling

- `keyword` unknown in debugger → 400, no mutation.
- No compatible heal candidate → 404 with `{ reason, triedTiers }`; spec marks step unverified (proposal), continues.
- Relaxed keyword → gate is a no-op (today's behaviour preserved exactly).
- visual.routes.ts heal path: pass `keyword` if available; if not, relaxed (no regression).

## 8. Cross-subsystem impact (Phase 0 specific)

| Subsystem | Impact | Risk |
|---|---|---|
| Locator Repo | Schema unchanged. Backfill fires *less* (stricter auto-apply). | Low |
| Step Debugger | + keyword field, + keyword validation, + gate warning. Locator/script persistence unchanged. | Low |
| Codegen | T3 block: pass keyword (likely already), add uniqueness re-verify. Non-blocking preserved. | Low–Med |
| `visual.routes.ts` | Inherits the gate via `scoreCandidates`; pass keyword or relaxed. | Low |
| Scripts/Functions | Keyword edit persists to script; no historical auto-rename. | Low |
| Proposals / Locator Health | Fewer, more-correct proposals; pipeline unchanged. | Low |
| N-rule pipeline | Untouched. | None |

## 9. Testing (TDD — write tests first)

- **Unit `interactionType.test.ts`:** keyword→class map; `classifyElement` for input/button/select/checkbox/a/contenteditable/role variants; `isCompatible` incl. DATE PICKER dual-class and relaxed.
- **Regression D1:** profile of a text input + candidate set containing `#btn-normal` (button) under keyword FILL → button is rejected; no heal to button.
- **Regression D2:** weak similarity, type-compatible → score stays low, `autoApply=false`, proposal created (not auto-applied).
- **Gate asymmetry:** CLICK against a non-button clickable (`a`, `[tabindex]`) is NOT rejected.
- **Debugger:** patch-step with valid keyword persists to script; unknown keyword → 400; mismatch keyword/locator → save + warning; FILL without value → warning.
- **Baseline replay (protocol §4):** capture current `data/healing-log.ndjson` scenarios; confirm previously-correct heals still pass after the gate (no false rejections).

## 10. Out of scope (later phases)

- Universal capture / generate+verify / self-replay (Phase 1 / WS-1).
- Shadow DOM / iframe / portal traversal in the scanner (Phase 1 / WS-3+WS-6 full).
- Universal date-picker capture across all families (Phase 1/2 — Widget Catalog).
- Custom keyword authoring (Phase 2 / WS-4).
- AI / Vision tiers (Phase 3 / WS-5).

## 11. Open questions — RESOLVED

- ✅ Codegen **already sends `keyword`** to `/api/heal` ([codegenGenerator.ts:2099](../../src/utils/codegenGenerator.ts#L2099)) and the route already destructures it ([healing.routes.ts:22](../../src/ui/routes/healing.routes.ts#L22)) — it just isn't used for gating yet. No codegen change needed for keyword passing (uniqueness re-verify §5.5 is still a codegen change).
- ✅ Debugger element-class gate is **client-side** (server has no live DOM at patch time) — see §5.6 note / §5.7.
- ✅ Keyword validation reuses a new cached `keywordRegistry.ts` util reading `src/data/keywords.json` (same file `nl.routes.ts` reads).
- None blocking.
