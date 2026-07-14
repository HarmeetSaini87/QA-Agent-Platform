# Element Reliability Platform — Phase 1 Final Architecture & Lessons Learned
**Status:** Phase 1 COMPLETE (Phase 0 · 1a · 1b-i · 1b-ii · 1c) — frozen 2026-07-14
**Purpose:** Canonical reference for the completed first generation of the Element Reliability Engine. Baseline before Phase 2.

---

## 1. Final Architecture

Every layer now speaks the same vocabulary: `frameChain`, `shadowHostChain`, multi-hop shadow (`>>>`), frame-aware execution.

```
                         ELEMENT RELIABILITY PLATFORM (Phase 1)

  RECORD TIME                                    PLAY / HEAL TIME
  ───────────                                    ────────────────
  content_script.js                              Generated Playwright spec
   ├─ snapshotElement ─┐                          ├─ buildLocatorExpr  (frameLocator chain + shadow split-all)
   ├─ shadowHostChain ─┤ single canonical         ├─ __scanAllFrames   (main + child frames, DFS, budgeted)
   │  (WP-6)           │ producer of              │    └─ __qaDomScan   (DOM_SCANNER_IIFE)
   ├─ buildUniversal-  │ '#a >> #b'  and          │         └─ __walkShadow  N-level pre-order DFS (WP-7B)
   │  Alternatives     │ 'hostA >>> hostB'        ├─ __tryAlts (T2)    frame + multi-hop shadow aware
   └─ countMatchesShadow (multi-hop verify)       ├─ __tryT3LLMHeal    frame + shadow snapshot (WP-4)
            │                                      └─ heal cascade  T1→T2→T3(LLM)→T4
            ▼                                                │
  recorderParser.ts  ── N1..N16, NF1..NF5 ──►  Locator Repo (data/locators.json)
   (frameContext / shadow-css passthrough)         · alternatives[].frameChain (additive)
            │                                       · healingProfile
            ▼                                                │
  ScriptStep { frameContext, iframeSelector }                ▼
                                               Server heal endpoints
                                                · /api/heal   scoreCandidates + write-back (frameChain canonicalized)
                                                · /api/heal-t3  LLM
                                                        │
                                               Resolver Platform (v1.0)
                                                · ResolutionCoordinator (unchanged)
                                                · RECOVERY_STRATEGIES:
                                                    PipelineRetry(100) → FrameStrategy(90) → Healing(80)
```

**Design invariants that held across all of Phase 1:**
- **Deterministic-first, AI-verified-never-trusted.** Every stored locator resolves to exactly one node at capture time; AI/LLM proposes, the uniqueness + interaction-type gate decides.
- **Generate-many → verify-unique → rank.**
- **Nothing halts** — unresolved steps become `HealingProposal`s in the approve/promote flow.
- **Stack detection tunes ranking only** — no hard framework branches in core (Recorder Laws 1–8).
- **Frame path lives only in `frameChain`; shadow path only in the `>>>` selector** — never cross-encoded (Frame Context Invariant).
- **Pure components produce knowledge; only persistence boundaries emit telemetry** (ADR-002).

## 2. Capability Matrix

| Capability | Recorder | Parser | Codegen | Healer (T3) | T3-LLM | Resolver | Delivered |
|---|---|---|---|---|---|---|---|
| Top-frame light DOM | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | pre-Phase-1 |
| Interaction-type heal gate | — | — | — | ✅ | — | ✅ | Phase 0 |
| Universal capture (no hard branches) | ✅ | ✅ | ✅ | — | — | — | Phase 1a |
| Shadow L1 (stable host) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 1b-i / 1b-ii |
| Shadow **N-level** (stable-host chain) | ✅ WP-6 | ✅ | ✅ WP-7A | ✅ WP-7B | ✅ WP-4 | ✅ WP-8 | **1c** |
| Same-origin iframe | ✅ | ✅ | ✅ | ✅ WP-3 | ✅ WP-4 | ✅ WP-8 | G1/G2 + **1c** |
| Nested iframe | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | **1c** |
| iframe → shadow / shadow → iframe compose | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | **1c (WP-5 proven)** |
| Portal-hosted elements | ✅ | ✅ | ✅ | ✅ | — | — | 1b-i |
| Cross-origin iframe | ❌ permanent (browser security) | | | | | | out of scope |

## 3. ADR Index (all frozen — unchanged by Phase 1c)

| ADR | Title | Domain |
|---|---|---|
| Widget ADR-001 | Widget Intelligence Platform | `docs/reliability/adr/` |
| Widget ADR-002 | Widget Telemetry & Intelligence Architecture | `docs/reliability/adr/` |
| Resolver ADR-001 | Provider architecture | `docs/resolver/adr/` |
| Resolver ADR-002 | Resolution pipeline | `docs/resolver/adr/` |
| Resolver ADR-003 | Telemetry separation | `docs/resolver/adr/` |
| Resolver ADR-004 | Intelligence pipeline | `docs/resolver/adr/` |
| Resolver ADR-005 | Policy governance | `docs/resolver/adr/` |
| Resolver ADR-006 | Runtime execution abstraction | approved-deferred (gates on M4) |

**Recorder Architecture Laws 1–8** (frozen 2026-07-08, commit d139cb2) also governed all recorder work and were not amended.

## 4. Qualification Summary

**Phase 1c dedicated suites — 188 tests, 100% green (2026-07-14):**

| Suite | Tests | Covers |
|---|---|---|
| frameContextBaseline | 39 | NF rules, frameContext propagation, SWITCH FRAME codegen, T2 frame helpers |
| buildLocatorExprMatrix | 49 | selectorType × frameCtx × shadow-css (incl. N-level) |
| frameScan | 31 | `__scanAllFrames`, budgets, canonicalization, IIFE + scoring neutrality |
| t3llmFrameSnapshot | 15 | frame-scoped + shadow-parity LLM snapshot |
| frameShadowPipeline | 13 | end-to-end frame×shadow composition + idempotency |
| multiHopShadowExec | 9 | split-all execution, L2-shadow fix |
| shadowTraversal | 12 | N-level DFS (6 rules) via extracted-source execution |
| recorderShadowChain | 10 | recorder chain capture via extracted-source execution |
| frameStrategy | 14 | resolver FrameStrategy + additivity |

**Regression discipline:** deterministic baseline = **22 pre-existing failures, unchanged from phase start to finish**. (Full-suite count flaps 62–64 due to 5 live-`:3003` API test files; isolate by excluding `flakyApiIntegration`, `selfHealingApi`, `nlApiIntegration`, `autoFileDefectApi`, `visual.aiAnalysis`.)

**Testing innovation:** the recorder and `DOM_SCANNER_IIFE` are browser-context code with no unit harness. Phase 1c validated them by **extracting the real function source and executing it against a mock DOM** — stronger than string inspection, no `jsdom`/browser dependency added.

## 5. Performance / Cost Characteristics

- **Scan budgets (named constants, `FRAME_SCAN_BUDGETS`):** main frame 500 regular + 300 shadow; each child frame 200 + 100; max depth 3, max 10 frames; **global `TOTAL_SCAN_CEILING = 2000`** candidates per scan (deterministic execution time on pathological pages).
- **Shadow depth cap** `MAX_SHADOW_DEPTH = 10` (safety bound; chains beyond are too fragile to store).
- **T3-LLM snapshot** preserved at 300 elements / 12 000-char truncation.
- **Determinism:** document-order hosts, pre-order DFS, visited WeakSet, hard-stop at budget — identical DOM → identical candidate set/order.
- **Backward-compat:** all persistence fields additive; pre-Phase-1c data (absent `frameChain`) still valid, no migration.

## 6. Known Deferred / Carried-Forward Items

| Item | Class | Owner |
|---|---|---|
| Widget W0 Track 3 (live recording) → W1.0 Sprint 2 → W1.1 → W1.2 → W1.3 → Phase 2C | Operational Hold | Widget workstream |
| Resolver M4 (Shadow/Canary), M5 (Baseline dataset), M6 (Policy simulator) | Deferred | Resolver workstream |
| F-1 (N9 anonymous-frame collapse), F-2 (NF1 over-swap) | Defect — design discussion needed | Recorder workstream |
| WP-7B global-budget vs per-host fairness | Optimization (not correctness) | future telemetry-gated |
| 13 pre-existing tsc errors (widget/resolver telemetry: `shadowComparison`, `componentName`, `library`) | Pre-existing debt — **not** Phase 1c | Widget/Resolver workstream (MF-02 candidate) |
| Working-tree WIP (codegen/types/recorderParser/telemetrySink/run-spawner, resolver docs, page-models) | Uncommitted at phase start, kept unstaged via hunk surgery | owning workstream to reconcile |
| WS-1 remainder (`bestSelector()` hard-branch overhaul), WS-4 (keyword intelligence), WS-5 (T4-LLM/T5-Vision) | Planned Phase 2/3 | — |
| `DOM_SCANNER_IIFE` extraction from string constant to compiled module | Tech debt (WS-6) | — |

## 7. Roadmap into Phase 2

Phase 1 delivered **generalized structural traversal** (frames + N-level shadow) end-to-end. Phase 2 is expected to build *on top of* this stable base rather than modify it:

- **WS-4 — Keyword / semantic intelligence:** richer ranking hints without hard framework branches.
- **Widget Platform reactivation** (post W0 Track 3 real dataset): W1.x aggregation → Capability Report → provider expansion (Phase 2C).
- **Resolver M4+**: shadow/canary rollout, baseline dataset, policy simulator.
- **T4-LLM / T5-Vision maturation** (WS-5): the resolver FrameStrategy + frame-aware snapshot are the integration seams these will plug into.

**Recommended Phase 2 entry conditions:** reconcile the working-tree WIP, resolve the pre-existing tsc breakage (restore a green build), and hold the F-1/F-2 design discussions — so Phase 2 starts from a clean build with no carried structural debt.

---

## Lessons Learned

1. **Freeze architecture early, decompose into focused WPs.** Every WP landed complete (code + tests + green gate) before the next started; nothing half-finished accumulated.
2. **Tests before features.** WP-1/WP-2 baselines pinned existing behavior first — so later changes had a regression tripwire (it caught FC-603, FS-502, and the SC-2/FS-302 pin flips).
3. **Isolate defects from planned scope.** Three latent correctness bugs surfaced during planned work (F-3 crash, WP-7A L2-shadow, WP-6 depth≥2 discard) and were each fixed as tracked, separately-tested changes — never silently folded in.
4. **A dependency correction beats an awkward intermediate state.** Reordering WP-7 before WP-6 meant the recorder never emitted chains the runtime couldn't execute — every completed WP stayed immediately usable.
5. **No test harness is not an excuse.** Extracting and executing real browser-context source against mocks gave genuine behavioral coverage of the recorder and IIFE without adding a dependency.
6. **Commit hygiene compounds.** Hunk-staging kept months of unrelated WIP out of every Phase 1c commit, so the entire phase is cleanly attributable and bisectable.
7. **Disclose, don't paper over.** The false "build clean" claim was corrected the moment it was found and re-disclosed at every gate thereafter; the WP-7B fairness tradeoff was flagged rather than silently resolved.
