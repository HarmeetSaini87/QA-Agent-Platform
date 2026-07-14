# Phase 1c — Closure Review
**Phase:** Phase 1c — Frame-Aware Healing & Advanced Shadow Reliability
**Date:** 2026-07-14
**Status:** ✅ COMPLETE — recommended for closure
**Reviewer gate:** approver-defined Phase 1c Exit Criteria

---

## 1. Exit-criteria audit

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | All WPs complete | ✅ | WP-1…WP-8 all committed (see §2). Execution order (approver-revised): WP-1→2→MF-01→3→4→5→7A→7B→6→8. |
| 2 | All Maintenance Fixes merged | ✅ | MF-01 (F-3 object-frameContext codegen crash guard) — commit `deef1c7`. No other MFs raised. F-1/F-2 deferred by approver decision (design discussions); F-4 observation only. |
| 3 | Regression baseline unchanged | ✅ | Deterministic suite: **22** pre-existing failures throughout (verified by excluding the 5 live-`:3003` API test files, which flap 62↔64 independently of Phase 1c). No Phase 1c change added a deterministic failure. |
| 4 | Qualification suites green | ✅ | Final sweep: **9 Phase 1c suites, 188 tests, 100% pass** (2026-07-14). |
| 5 | ADRs unchanged | ✅ | `git diff 5472ee6~1..c7526d2` touches zero ADR files. FrameStrategy uses the RecoveryStrategy registry's sanctioned extension point — the contract interface is unchanged, so no ADR amendment was required. |
| 6 | Public contracts frozen | ✅ | All type changes additive (no field removed/renamed): `DomCandidate.frameChain?`, `LocatorAlternative.frameChain?`, `HealingProposal.frameChain?`, plus new exports `FRAME_SCAN_BUDGETS`, `canonicalizeFrameChain`, `FrameStrategy`. Pre-WP-3 data (absent field) still valid. |
| 7 | Handover updated | ✅ | `docs/reliability/HANDOVER-2026-07-11.md` Phase 1c section updated to COMPLETE (this closure). Memory `project_phase1_reliability_status` updated. |
| 8 | Deferred work still accurate | ✅ | Widget Platform W0 Track 3 / W1.x / Phase 2C untouched and still Operational Hold. Resolver M4–M6 untouched. WS-4 (Phase 2) / WS-5 (Phase 3) untouched. `bestSelector()` hard-branch overhaul (WS-1 remainder) still deferred. |

## 2. Work-package ledger

| WP | Gap | Commit | Tests |
|---|---|---|---|
| WP-1 baseline | G-6 | `5472ee6` | frameContextBaseline 39 |
| WP-2 matrix | G-7 | `5472ee6` | buildLocatorExprMatrix 49 |
| MF-01 crash guard | F-3 | `deef1c7` | (in baseline suite) |
| WP-3 frame scan | G-1 | `6d1e3ac` | frameScan 31 |
| WP-4 T3 snapshot | G-2 | `5815373` | t3llmFrameSnapshot 15 |
| WP-5 composition | G-3 | `66d5976` | frameShadowPipeline 13 |
| WP-7A multi-hop exec | G-4a | `fa107be` | multiHopShadowExec 9 |
| WP-7B N-level discovery | G-4b | `a966177` | shadowTraversal 12 |
| WP-6 recorder chain | G-5 | `3da8ac5` | recorderShadowChain 10 |
| WP-8 FrameStrategy | G-8 | `c7526d2` | frameStrategy 14 |

**Total Phase 1c tests added: 188** (9 suites, all green). All 8 gaps (G-1…G-8) closed.

## 3. Capabilities delivered

- **Frame-aware discovery** — `__scanAllFrames` scans same-origin iframes (DFS, budgeted, isolated); candidates tagged with canonical `frameChain`.
- **N-level shadow discovery** — recursive `__walkShadow` (deterministic, global-budget, visited-guarded) replaces the L1/L2 hand-unroll.
- **Multi-hop shadow execution** — split-all at all consumption sites; fixed a latent L2-shadow execution defect shipped since 1b-ii.
- **Frame-aware T3-LLM snapshot** — context captured from the step's frame, shadow-parity included.
- **Recorder host-chain capture** — canonical `hostA >>> hostB >>> inner`; fixed a latent depth≥2 discard defect.
- **End-to-end composition** — frame + shadow compose through scan→score→persist→execute, idempotent.
- **Resolver FrameStrategy** — frame-scoped healing wired into the recovery registry, fully additive.

## 4. Latent defects fixed (beyond planned scope)

1. **MF-01 / F-3** — object-shaped `frameContext` crashed spec generation at 3 sites.
2. **WP-7A** — Phase 1b-ii L2 shadow candidates (`l1 >>> l2 >>> inner`) were never executable (first-split-only runtime).
3. **WP-6** — depth≥2 shadow elements captured only the innermost (unreachable) host → candidate silently discarded.

## 5. Carried-forward items (unchanged, still accurate)

- **F-1** (N9 anonymous-frame collapse) & **F-2** (NF1 over-swap) — deferred to dedicated design discussions.
- **WP-7B global-budget vs per-host-fairness tradeoff** — deferred optimization; a per-host fairness sub-cap can be added later without violating Rule 2. Flagged for real-world telemetry.
- **Pre-existing tsc breakage** (13 errors in widget/resolver telemetry: `shadowComparison` on `ResolutionTelemetry`, `componentName`/`library` on `FrameworkHints`) — NOT Phase 1c; owned by the Widget/Resolver workstream. Vitest unaffected. **Recommend logging as a separate debt item (MF-02 candidate for that workstream).**
- **Working-tree WIP** in `codegenGenerator.ts`, `types.ts`, `recorderParser.ts`, `telemetrySink.ts`, `run-spawner.ts`, resolver docs, page-models — pre-existing at Phase 1c start, deliberately left unstaged throughout (every Phase 1c commit used hunk surgery to exclude it). **Recommend the owning workstream reconcile this WIP.**

## 6. Recommendation

**Close Phase 1c.** All eight gaps closed, all exit criteria met, 188 qualification tests green, zero deterministic regressions, no ADR or public-contract changes. The platform now has generalized frame + shadow support end-to-end (recorder → parser → codegen → healer → resolver).

Next roadmap items (Widget W0 Track 3, Resolver M4) remain blocked/deferred exactly as before Phase 1c and are outside this phase's scope.
