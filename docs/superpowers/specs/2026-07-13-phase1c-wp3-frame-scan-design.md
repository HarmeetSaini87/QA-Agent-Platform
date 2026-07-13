# Phase 1c WP-3 — Frame-Aware DOM Scanning: Design
**Date:** 2026-07-13
**Status:** ✅ APPROVED & FROZEN 2026-07-13

**Freeze record (approver decisions):**
- **OQ-1:** ✅ `iframe:nth-of-type(n)` approved as deterministic last resort. Safeguards: index computed from the CURRENT parent document at scan time (position among the owner parent's iframe children); if the owner element cannot be mapped unambiguously to an index, OR the resulting selector is not unique document-wide, skip the frame. Fallback order: `#id` → `[name]` → `[src*=…]` → `iframe:nth-of-type(n)` → skip.
- **OQ-2:** ✅ `TOTAL_SCAN_CEILING = 2000`. Main frame always completes first; child frames in frozen DFS order; stop at ceiling.
- **OQ-3:** ✅ `frameChain` persistence approved — additive JSON field, no migration.
- **NEW INVARIANT — Frame Chain Canonicalization:** before persisting or comparing a frameChain: trim whitespace around every segment, collapse repeated separators, reject empty intermediate segments. `'#a >> #b'` is canonical; `'#a  >>   #b'` must normalize to it.
- **Refined DoD:** frame-aware scanning works across same-origin iframes; main-frame behavior byte-for-byte compatible when no frameChain present; no scoring changes; deterministic candidate identity; ceiling enforced; all new tests pass; regression baseline stays at 62.
**Gap:** G-1 (healer DOM scan is main-frame only)
**Parent spec:** `2026-07-12-phase1c-implementation-spec.md` (frozen)
**Frozen design principles:** approved 2026-07-13 (approver) — restated in §2 and binding.

---

## 1. Problem

`DOM_SCANNER_IIFE` (`healingEngine.ts:294+`) scans exactly one `document`. Every caller invokes it via `page.evaluate(...)`, which executes in the **main frame only**. Elements inside same-origin iframes can never become heal candidates, so iframe-hosted steps have no deterministic T3 path.

Callers today:
| Caller | Site | Context |
|---|---|---|
| Prescan (auth page) | `codegenGenerator.ts:2797` | `__authPage.evaluate(__DOM_SCAN)` |
| Prescan (per-page) | `codegenGenerator.ts:2916` | `__psPage.evaluate(__DOM_SCAN)` |
| Resolver HealingStrategy | `recoveryStrategies.ts:225` | `ctx.page.evaluate(DOM_SCAN_SCRIPT)` — **WP-8 scope, not touched in WP-3** |

## 2. Frozen design principles (approver, 2026-07-13)

1. **Caller-orchestrated frame traversal.** `DOM_SCANNER_IIFE` stays document-scoped and Playwright-free. Frame iteration lives in callers using Playwright frame APIs.
2. **`DomCandidate.frameChain?: string | null`** — additive field, mirrors `shadowHostSelector` precedent.
3. **Budgets are named configuration constants**, not magic numbers.
4. **Deterministic ordering:** main frame first, then child frames in DOM traversal order, depth-first.
5. **Per-frame failure isolation:** a frame that fails to scan (navigation, detach, evaluate error) is skipped; the scan continues.
6. **Candidate identity** = `frameChain + shadowHostSelector + selector`.
7. **Scoring unchanged.** `frameChain` constrains WHERE candidates come from, never affects score. No confidence bonus.

**Frame Context Invariant (binding):**
- `frameChain == null` ⇔ candidate belongs to the main frame.
- Non-null `frameChain` is always a valid path from main frame to the candidate's frame in the **existing `'#outer >> #inner'` format** (the format `buildLocatorExpr:69-74` and `__buildLoc` already parse).
- No alternate encoding is permitted anywhere in the pipeline.

## 3. Design

### 3.1 Contract changes (healingEngine.ts — additive only)

```ts
// DomCandidate (additive, alongside shadowHostSelector)
frameChain?: string | null;   // '#outer >> #inner' | null = main frame (Frame Context Invariant)

// Named budget constants (exported; baked into generated specs at generation time)
export const FRAME_SCAN_BUDGETS = {
  MAIN_REGULAR:        500,  // unchanged Phase 1b-ii budget
  MAIN_SHADOW:         300,  // unchanged Phase 1b-ii L1+L2 ceiling
  CHILD_REGULAR:       200,  // per child frame
  CHILD_SHADOW:        100,  // per child frame
  MAX_FRAME_DEPTH:     3,    // main = depth 0; children scanned to depth 3
  MAX_FRAMES_SCANNED:  10,   // total child frames per scan (visible frames only)
} as const;
```

`__qaDomScan` itself is **unchanged in signature and behavior** for the main frame. It gains one optional parameter: `__qaDomScan(budgetOverride?)` so child-frame invocations can pass the reduced budgets. Default = current 500/shadow budgets → zero behavioral change for existing callers. (No frame logic inside the IIFE — principle 1.)

### 3.2 Frame discovery & ordering (caller-side helper)

New generated-spec helper `__scanAllFrames(page)` (emitted next to `__DOM_SCAN` in `generateCodegenSpec`); same algorithm later reused by WP-8 in TypeScript for the resolver:

1. **Main frame:** `page.evaluate(__DOM_SCAN)` → candidates with `frameChain: null`. Emitted first (principle 4).
2. **Discovery:** walk `page.mainFrame().childFrames()` depth-first. DOM traversal order is preserved by resolving each frame's owner `<iframe>` element order within its parent document.
3. **Per-frame filter (all must hold):**
   - depth ≤ `MAX_FRAME_DEPTH`
   - running total < `MAX_FRAMES_SCANNED`
   - same-origin (frame.evaluate reachable — cross-origin throws → skip, by design)
   - **visible:** owner iframe element has a non-zero bounding box (mirrors recorder `_iframeIsVisible`)
4. **Frame selector derivation** (for the chain segment) mirrors the recorder's priority (`content_script.js _iframeSelector`): `#id` → `iframe[name="…"]` → `iframe[src*="<pathname>"]` → positional `iframe:nth-of-type(n)` **as last resort** (recorder uses bare `iframe`; the scanner needs uniqueness within the parent document — flagged as OQ-1 below).
   - Segment verified unique within its parent document before use; if not unique after all fallbacks, the frame is **skipped** (never emit an ambiguous chain — "never silently wrong").
5. **Chain construction:** `parentChain ? parentChain + ' >> ' + segment : segment`. Invariant format only.
6. **Scan:** `frame.evaluate(__DOM_SCAN, childBudgets)` → tag every returned candidate with the chain.
7. **Isolation:** each frame's discovery+scan wrapped in try/catch; failure logs to heal-log (`frame-scan-skipped`, chain, reason) and continues (principle 5).

### 3.3 Selector semantics for frame candidates

- Candidate `selector`/`cssSelector`/`xpathSelector`/`shadowHostSelector` remain **frame-relative** (relative to the candidate's own document). The frame path lives ONLY in `frameChain` — never embedded into the selector string (Frame Context Invariant: no alternate encoding).
- `pickBestSelector` is **unchanged** in wrapping logic: shadow wrapping stays as Phase 1b-ii built it; it must simply **carry `frameChain` through** to its result object (additive output field).
- Consumers compose at execution time exactly as today: winner `{selector, selectorType, frameChain}` → `__buildLoc(page, selector, selectorType, frameChain)` — the existing `'>>'`-chain plumbing (FC-6xx baseline tests) already handles it.

### 3.4 Scan lifecycle (end-to-end, WP-3 scope)

```
generated spec (prescan, beforeAll)
  __scanAllFrames(page)
    ├─ main frame  → candidates(frameChain: null)          [budgets: MAIN_*]
    └─ child frames (DFS, filtered) → candidates(frameChain: '#a' / '#a >> #b')  [budgets: CHILD_*]
  → POST /api/prescan { candidates }        (schema additive — frameChain rides along)
  → page-model store (data/page-models/*)   (JSON — additive field persists untouched)

server /api/heal (unchanged logic)
  scoreCandidates(profile, candidates, keyword)   — frameChain passthrough, no score effect
  winner { selector, selectorType, confidence, frameChain }

write-back (T2/T3 promote, proposals)
  Locator.alternatives[] entry gains optional frameChain  (additive)
  HealingProposal gains optional frameChain               (additive)

execution of healed selector
  __buildLoc(page, selector, type, winner.frameChain ?? step iframeCtx)  — existing plumbing
```

WP-3 does NOT touch: `scoreCandidates` internals, resolver strategies (WP-8), T3-LLM snapshot (WP-4), recorder (WP-6).

### 3.5 Candidate identity & dedup

Where candidates are merged or deduplicated (prescan store, proposal dedup), identity is the triple `(frameChain ?? '') + '|' + (shadowHostSelector ?? '') + '|' + selector` (principle 6). Identical widgets in sibling frames stay distinct.

### 3.6 Error handling summary

| Failure | Handling |
|---|---|
| Cross-origin frame | Skip silently (expected; by design) |
| Frame detached mid-scan / evaluate throws | try/catch → heal-log `frame-scan-skipped` → continue |
| Frame selector not unique in parent | Skip frame (no ambiguous chains) → heal-log |
| Budget exhausted | Stop scanning further frames; main-frame results always complete |
| All frames fail | Result = main-frame candidates only (today's behavior — graceful floor) |

## 4. Files affected

| File | Change |
|---|---|
| `src/utils/healingEngine.ts` | `DomCandidate.frameChain` (additive), `FRAME_SCAN_BUDGETS` constants, `__qaDomScan(budgetOverride?)`, `pickBestSelector` result carries frameChain |
| `src/utils/codegenGenerator.ts` | Emit `__scanAllFrames` helper; prescan call sites (2797, 2916) switch to it |
| `src/data/types.ts` | Optional `frameChain` on `LocatorAlternative` + healing-proposal shape (additive) |
| `src/ui/routes/healing.routes.ts` | Winner passthrough only (no logic change expected — verify) |

## 5. Test plan (per spec §7)

- IIFE-string tests: budget override parameter present; no frame logic inside IIFE.
- `__scanAllFrames` spec-string tests: helper emitted; DFS + visibility + uniqueness guards present; try/catch isolation present.
- Unit: chain construction (`null` main; single; nested), identity triple, budgets as constants (no magic numbers in emitted code).
- `pickBestSelector`: frameChain passthrough on every branch; non-frame candidates byte-identical to Phase 1b-ii outputs (regression vs SC-6…SC-9).
- `scoreCandidates`: score identical with/without frameChain (principle 7 pin).
- Baseline gates: FC/LM suites green; full suite 62 pre-existing failures unchanged.

## 6. Qualification scenarios (Q1c series, fixture-based)

Fixture `tests/fixtures/phase1c-frames.html`:
| # | Scenario | Expected |
|---|---|---|
| Q1c-1 | Element in visible same-origin iframe | Candidate tagged `'#frame1'`; healed selector resolves to exactly 1 element |
| Q1c-2 | Element in nested iframe | `'#outer >> #inner'` chain; resolves 1 |
| Q1c-3 | Shadow-hosted element inside iframe | `frameChain + shadowHostSelector` both set; `shadow-css` + chain compose |
| Q1c-4 | Invisible/analytics iframe | Not scanned; no candidates from it |
| Q1c-5 | Cross-origin iframe | Skipped; scan completes; main candidates intact |
| Q1c-6 | Identical widget in two sibling frames | Two distinct candidates (identity triple); no collision |
| Q1c-7 | Frame count > `MAX_FRAMES_SCANNED` | Cap respected; deterministic which frames were scanned (DFS order) |

## 7. Open questions for this review

- **OQ-1 (frame segment last resort):** recorder falls back to bare `iframe`; scanner requires uniqueness. Proposed: `iframe:nth-of-type(n)` within parent as deterministic last resort, else skip. Approve or restrict to skip-only?
- **OQ-2 (prescan payload size):** worst case adds 10 × (200+100) = 3 000 candidates to `/api/prescan`. Existing endpoint/page-model store has no size guard. Accept, or add a total-candidate ceiling constant (e.g. `TOTAL_SCAN_CEILING = 2000`, drop lowest-depth-last)?
- **OQ-3 (`LocatorAlternative.frameChain`):** persisting frameChain on write-back alternatives touches `locators.json` shape (additive). Confirm acceptable for stored-data compatibility (old readers ignore unknown fields — JSON store, no schema validation).
