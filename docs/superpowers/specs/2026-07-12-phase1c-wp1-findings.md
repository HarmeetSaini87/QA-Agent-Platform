# Phase 1c WP-1 — Baseline Findings (Triage Register)
**Date:** 2026-07-12
**Source:** WP-1 baseline test authoring (`src/utils/__tests__/frameContextBaseline.test.ts`, 37 tests)
**Rule:** Per implementation-spec §8b, defects exposed by baseline tests are triaged separately — they are NOT silently folded into Phase 1c scope. Each finding below is PINNED by a test that asserts today's (defective) behavior; the pin flips when the fix lands.

| ID | Classification | Decision (approver, 2026-07-12) |
|---|---|---|
| F-1 | Defect (latent, narrow trigger) | 🟡 Deferred — dedicated fix, not a WP-3 blocker. Pinned by FIND-101 |
| F-2 | Defect (behavioral, heuristic over-reach) | 🟡 Deferred — own design discussion (NF1 changes impact existing recordings). Pinned by FC-302/FC-303 |
| F-3 | Defect (crash, masked in common path) | ✅ **FIXED — MF-01 (2026-07-13)**: string guard at all three unguarded sites (incl. `generateDebugSpec` fcLiteral, discovered during implementation — same crash class). FIND-103 flipped to FC-507 positive test; +2 MF-01 regressions. Gate: 62/2687, pre-existing set unchanged |
| F-4 | Observation (heuristic working as designed, sharp edge) | 📝 No action — remains documented. Pinned by FIND-102 |

---

## F-1 — N9 collapses consecutive SWITCH FRAMEs to different ANONYMOUS frames

- **Where:** `recorderParser.ts` N9 `dualLocatorCollapse` (~line 868), applied before NF rules.
- **Behavior:** Two consecutive `SWITCH FRAME` steps to **different** frames whose recorded `value` (frame name) is empty on both (frames with no name/id/src) satisfy N9's collapse predicate: same keyword + same (empty) value + different locators + null locatorIds → second transition **dropped**.
- **Impact:** Nested-anonymous-iframe recordings lose the inner frame entry. Downstream, the frame stack in codegen never pushes the inner frame → all inner-frame locators scoped to the wrong frame.
- **Trigger likelihood:** Low (requires both frames anonymous — recorder falls back `name → id → src` before emitting empty).
- **Interlock:** When the dropped SWITCH FRAME was the only one before an object-frameContext step, F-3's crash is unmasked (cascade).
- **Candidate fix (NOT WP-1):** N9 skips steps whose keyword ∈ {SWITCH FRAME, SWITCH MAIN} — frame transitions are never dual-emit noise. One-line predicate guard + tests.
- **Suggested WP:** fold into WP-3 review or a standalone micro-fix after WP-2, approver's call.

## F-2 — NF1 relocates legitimate pre-switch actions into/out of frames

- **Where:** `recorderParser.ts` NF1 `fixFrameSwitchOrder` (line 964).
- **Behavior:** NF1 swaps EVERY `(action, frame-switch)` adjacent pair, with no check whether the action actually originated in the target frame. Legitimate sequences are corrupted:
  - `CLICK(main) → SWITCH FRAME` ⇒ swap ⇒ CLICK executes frame-scoped (wrong root).
  - `CLICK(in-frame) → SWITCH MAIN` ⇒ swap ⇒ CLICK executes on main (wrong root).
- **Impact:** Any recording where a user acts immediately before entering/leaving an iframe mis-scopes that action; execution then fails and burns a heal cycle (or heals to a wrong-frame element).
- **Why it exists:** real Chrome-extension race (in-frame action HTTP arriving before its SWITCH_FRAME). The fix over-corrects because it cannot distinguish the race from legitimate order.
- **Candidate fix (NOT WP-1):** swap only when the action step carries `frameContext`/`iframeSelector` matching the frame being switched to (i.e., evidence the action came FROM that frame). Requires care: the object-shaped frameContext (F-3) is the evidence field.
- **Suggested WP:** natural companion to WP-3 (frame-aware healing) design review — same evidence plumbing.

## F-3 — Object-shaped `step.frameContext` crashes `generateCodegenSpec`

- **Where:** `codegenGenerator.ts:3125` (and `:3199`) — `buildLocatorExpr(..., (step as any).frameContext)` called **without** the `typeof === 'string'` guard that `generateStepCode` has at `:589`. `buildLocatorExpr:71` then calls `.split()` on the object → `TypeError: frameCtx.split is not a function` → whole spec generation throws.
- **Trigger:** a step carrying the recorder's object `frameContext` (every step recorded inside an iframe — `parseRecorderEvent` copies it verbatim, `recorderParser.ts:500`) reaching codegen with **no preceding SWITCH FRAME** in the same script (the frame stack normally overwrites the object with a string at `:3083`, masking the bug).
- **Impact:** Run fails at generation time (no spec, no tests executed) — worst failure class. Reachable via F-1's dropped SWITCH FRAME, script edits that remove the switch step, or partial re-recordings.
- **Candidate fix (NOT WP-1):** apply the same string guard at the two unguarded call sites (2-line change) — or normalize `step.frameContext` to string-or-null at the parser boundary (bigger, cleaner; touches stored data expectations).
- **Suggested WP:** guard variant is a strong candidate for immediate micro-fix approval before WP-3 (it is a crash, and WP-3 will touch this exact plumbing).

## F-4 — N9 eats consecutive empty-value CLICKs on different locators when locatorIds are absent

- **Where:** N9 dual-emit guard (`recorderParser.ts:892-895`) requires distinct NON-NULL locatorIds to keep both steps.
- **Behavior:** Steps without locatorIds (hand-authored scripts, imports, API-created steps) lose the second of two consecutive empty-value CLICKs on different elements.
- **Classification:** Observation — the guard was designed around recorder-created steps (which always have locatorIds). Documented sharp edge, not scheduled for change.

---

## Baseline suite summary

- File: `src/utils/__tests__/frameContextBaseline.test.ts`
- 37 tests / 37 green: FC-1xx NF1 (5+pin), FC-2xx NF2 (3), FC-3xx NF4 (3+pin), FC-4xx parse propagation (6), FC-5xx spec emission + frame stack (8+2 pins), FC-6xx T2 heal helpers (5), FC-7xx buildLocatorExpr smoke (4).
- Store + fs mocked; no data/*.json or tests/codegen writes from the suite.
- WP-2 will extend FC-7xx into the full selectorType × frameCtx × shadow matrix.
