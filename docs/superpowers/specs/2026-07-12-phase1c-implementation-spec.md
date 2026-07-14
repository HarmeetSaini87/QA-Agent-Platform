# Phase 1c — Implementation Specification
**Phase title:** Phase 1c — Frame-Aware Healing & Advanced Shadow Reliability
**Date:** 2026-07-12
**Status:** ✅ APPROVED & FROZEN 2026-07-12 (incl. S-10). Amendments require explicit approver sign-off.
**Type:** Implementation specification (NOT an architecture proposal — architecture is frozen; ADR-001/ADR-002 and Recorder Laws 1–8 unchanged)
**Input:** `2026-07-12-phase1c-gap-analysis.md` (verified current state, G-1…G-8)
**Supersedes:** the Phase 1c scope table in `docs/reliability/HANDOVER-2026-07-11.md` §2 (written before code review)

---

## 1. Objective

Complete **iframe-aware healing and qualification**, and extend shadow DOM reliability, so that locator capture AND healing work across:

- iframe (same-origin)
- nested iframe
- shadow → iframe
- iframe → shadow
- nested shadow + nested iframe combinations

while maintaining deterministic traversal, stable locator generation, and execution reliability. Capture and execution for frames already ship (G1/G2, chained `frameLocator`); this phase closes the **heal-time** paths and locks everything with tests.

## 2. Scope

| WP | Gap | Deliverable |
|---|---|---|
| WP-1 ✅ 2026-07-12 | G-6 | DONE — `src/utils/__tests__/frameContextBaseline.test.ts`, 37/37 green; full suite 62 pre-existing failures unchanged (with/without WP-1: 2640/2603 passed, 62/62 failed). 4 findings triaged separately: `2026-07-12-phase1c-wp1-findings.md` (F-1 N9 anonymous-frame collapse, F-2 NF1 over-swap, F-3 object-frameContext codegen crash, F-4 N9 locatorId-less collapse). Zero production changes. |
| WP-2 ✅ 2026-07-13 | G-7 | DONE — `src/utils/__tests__/buildLocatorExprMatrix.test.ts`, 45/45 green: full selectorType matrix (LM-1xx), single frame (LM-2xx), nested chain (LM-3xx), frameCtx edges (LM-4xx), shadow×frame incl. multi-hop first-split PIN for WP-7 (LM-5xx), parser passthrough (LM-6xx). **Resolves OQ-2:** parser passes multi-hop `>>>` untouched; codegen split is the only WP-7 gap. Zero production changes. |
| WP-3 🚧 impl 2026-07-13 | G-1 | Design frozen (`2026-07-13-phase1c-wp3-frame-scan-design.md` + freeze record). Implemented: `DomCandidate.frameChain`, `FRAME_SCAN_BUDGETS` (ceiling 2000), `canonicalizeFrameChain()`, IIFE budget override (defaults byte-identical), `__scanAllFrames` spec helper (DFS, OQ-1 fallback chain, visibility, per-frame isolation, ceiling), prescan call-site switch, `__tryAlts` per-alternative frameChain execution, persistence passthrough (T2/T3 write-back, proposal, response, dedup identity incl. frameChain). Tests: `frameScan.test.ts` 27 green; SC-5 pin updated (spec-sanctioned, old pin commented). `pickBestSelector` needed NO change — frameChain rides on `ScoredCandidate.candidate`. |
| WP-4 🚧 impl 2026-07-13 | G-2 | Frame-aware + shadow-aware T3-LLM snapshot. `__tryT3LLMHeal` gains `iframeCtx`; snapshot root via `__buildLoc(page,'body','css',iframeCtx)` (main frame → page.locator('body'); chain → frameLocator…), collects from `bodyEl.ownerDocument`, adds bounded shadow-hosted elements (data-testid→stable #id host rule, skip unstable) with additive `shadowHost` hint; returned-selector verify also frame-scoped; call site passes step ctx. Preserved: 300 cap, 12000 truncation, `/api/heal-t3` body + prompt, LLM behavior (frozen boundaries). Tests: `t3llmFrameSnapshot.test.ts` 15 green. Generated spec transpiles (esbuild); generator adds 0 tsc errors. |
| WP-5 🚧 impl 2026-07-13 | G-3 | Integration + qualification only — NO new algorithm (G-3 emerges from WP-3+WP-4, confirmed). `frameShadowPipeline.test.ts` 13 green drives the REAL exported functions end-to-end: scan candidate {frameChain, shadowHostSelector} → `scoreCandidates`/pickBestSelector (shadow-css, frameChain preserved) → LocatorAlternative write-back (frameChain canonicalized) → JSON persist/reload → `buildLocatorExpr` executable (`frameLocator(...).locator(host).locator(inner)`) → persist again identical. Covers single+nested frame×shadow, frame-only, shadow-only, non-frame/non-shadow byte-compat, and full-lifecycle round-trip idempotency (PL-501). Verified IIFE returns shadow candidates (`.concat(shadowMapped)`, healingEngine.ts:488) so `__scanAllFrames` tags them with frameChain. |
| WP-6 ✅ 2026-07-14 | G-5 | Recorder nested-shadow host-CHAIN capture. New shared `shadowHostChain(el)` helper (single source of truth for `snapshotElement` + healing-profile fingerprint) walks all shadow boundaries → canonical `hostA >>> hostB >>> inner`, honoring I1 outer→inner order, I2 stable-hosts-only, I3 discard-whole-chain-on-unstable, I4 ` >>> ` separator, I5 visited-WeakSet, I6 depth-1 byte-identical. `countMatchesShadow` + `tryCandidate` generalized to multi-hop (walk each boundary, count in innermost roots). **Fixes a real pre-WP-6 defect:** depth≥2 shadow elements previously captured only the innermost host (unreachable from document) → `countMatchesShadow`=0 → candidate discarded; they now produce a working chain. Validated by EXECUTING the extracted real recorder functions vs mock DOM (`recorderShadowChain.test.ts` 10) — no browser harness added. |

> **WP-6 validation chain (recorder has no isolated execution harness):** Recorder→Parser→Codegen→Spec is proven by composition — (1) `recorderShadowChain.test.ts` RC-1xx/2xx: real `shadowHostChain`/`countMatchesShadow` executed vs mocks (canonical order, stable-only, multi-hop counting); (2) parser passthrough LM-601/602/603 (multi-hop `>>>` survives parse untouched); (3) codegen multi-hop LM-505–510 + MH-2xx (chain → identical Playwright locator). The approver's "record→generate→replay→re-record→same locator" property follows: `shadowHostChain` is a deterministic pure function of the element's shadow ancestors with a canonical join, so identical DOM → identical chain → identical generated locator.
| WP-7A ✅ 2026-07-13 | G-4 (exec) | Multi-hop shadow EXECUTION — split-all on ` >>> ` at all 3 consumption sites (static `buildLocatorExpr`, T2/T3 `__buildLoc`, debug-spec heal-gate `__buildLoc`) → one chained `.locator()` per hop. Also FIXES a latent defect: Phase 1b-ii L2 shadow candidates (host chain `l1 >>> l2`) produced 3-part selectors the old first-split runtime couldn't execute. Tests: `multiHopShadowExec.test.ts` 9 + LM-505..510 (pins flipped) + FC-603 (baseline pin flipped, sanctioned). NO traversal change. |
| WP-7B ✅ 2026-07-13 | G-4 (traversal) | Healer N-level shadow DISCOVERY. Replaced the IIFE's two hand-unrolled L1/L2 blocks with one recursive pre-order DFS `__walkShadow` honoring the 6 frozen rules: R1 deterministic (doc-order, pre-order), R2 single GLOBAL budget SHADOW_TOTAL (removed SHADOW_L1 + per-host caps), R3 mandatory `bestHostSel` (null → skip host+subtree), R4 visited WeakSet, R5 pre-order (host before descendants), R6 hard stop at exhaustion (no partial descent). MAX_SHADOW_DEPTH=10 safety bound. Tested by EXECUTING the real extracted `__walkShadow` source against a mock host-tree (no jsdom dep) — `shadowTraversal.test.ts` 12 green (determinism, global budget, skip-subtree, visited, pre-order, depth-4 chain, depth cap). Sanctioned pin flips: SC-2 `break outer`, FS-302/303 `SHADOW_L1`, FS-502 `__walk` disambiguation. **DISCLOSED tradeoff below.** |

> **WP-7B disclosed tradeoff (fairness vs. Rule 2):** honoring frozen Rule 2 literally (single global budget, no per-host caps) means on a pathological page where one shadow host contains >SHADOW_TOTAL interactive elements, that first host could consume the entire budget and starve later hosts — whereas 1b-ii's per-host cap (20/10) spread coverage. For realistic shadow pages (many small hosts) the global budget is neutral-to-better (300 across unlimited hosts vs. old 200 across ≤50). Flagged for the post-WP-7B qualification sweep; if the sweep shows starvation, a per-host fairness sub-cap can be added WITHOUT violating Rule 2 (global cap still bounds total). No action taken now — following the frozen rule as written.
| WP-8 ✅ 2026-07-14 | G-8 | Resolver `FrameStrategy` — frame-scoped T3 healing when a frame context exists. Registered at priority 90 (between PipelineRetry-100 and Healing-80); existing order preserved. Single responsibility: descend to the live Frame (iframe `$`→`contentFrame` per hop), run the SAME `DOM_SCAN_SCRIPT` in it, score with the SAME `scoreCandidates`/threshold, return a frameLocator-scoped locator. Delegates chain construction to `canonicalizeFrameChain`; zero new heuristics (scoring byte-identical to HealingStrategy). Coordinator UNCHANGED — its existing try/catch + first-success loop provides failure isolation. Tests: `frameStrategy.test.ts` 14 (canHandle gating, frame-scoped recover, nested chain, unresolvable/throw/below-threshold → recovered:false, registry order, **additivity qualification** FR-4xx: frame step → FrameStrategy first + Healing fallback; non-frame step → exactly the pre-WP-8 set). No RecoveryStrategy contract change (registry-sanctioned extension point — no ADR amendment). |

Execution order (amended 2026-07-13 — approver dependency correction): WP-1 ✅ → WP-2 ✅ → **MF-01** ✅ → WP-3 ✅ → WP-4 ✅ → WP-5 ✅ → **WP-7A** (multi-hop execution) → **WP-7B** (N-level traversal) → **WP-6** (recorder host-chain capture) → WP-8. WP-7 moved BEFORE WP-6 so the runtime can consume multi-hop `>>>` the moment the recorder emits it (every capture immediately executable); WP-7 split into A (low-risk execution) then B (higher-risk traversal). Dependency correction, not scope change. One WP at a time; each lands complete before the next.

**Known-failure baseline correction:** 62 (measured 2026-07-12, replaces the handover's 65 everywhere).

## 3. Non-Scope (frozen)

- **Cross-origin iframes** — impossible by browser security model. Permanent exclusion.
- **Widget Intelligence Platform** — Operational Hold. Zero changes under `src/widget/`.
- **Resolver Platform redesign** — WP-8 uses the sanctioned strategy-registry extension point only; no coordinator/pipeline changes.
- **WS-4 (keyword intelligence), WS-5 (T4-LLM/T5-Vision upgrades)** — Phase 2/3.
- **`DOM_SCANNER_IIFE` extraction to compiled module** — stays tech-debt (WS-6).
- **`bestSelector()` hard-branch overhaul** — WS-1 remainder, Phase 2.
- **Ambiguous shadow host relaxation** — hosts without stable `data-testid`/`#id` REMAIN skipped (1b-ii decision stands). WP-7 generalizes depth for stable-host chains only. Any relaxation requires a new decision, out of this phase.
- **New telemetry schemas** — ADR-002 invariant untouched; existing heal-log/proposal flows carry the new fields additively.

## 4. Design constraints (binding on all WPs)

1. **Additive contracts only.** `DomCandidate.frameChain?: string | null` mirrors the `shadowHostSelector?` precedent. Existing candidates (no frame) behave byte-identically.
2. **IIFE stays document-scoped.** Frame orchestration lives in callers (generated spec / resolver strategy) using Playwright frame APIs; `__qaDomScan` never reaches across frame boundaries.
3. **Frame chain format is the existing `'#a >> #b'` convention** (already parsed by `buildLocatorExpr:69-74` and `__buildLoc`). No new format.
4. **Storage format for nested shadow:** `hostA >>> hostB >>> inner` (extends the existing ` >>> ` convention). `buildLocatorExpr` splits on ALL ` >>> ` separators → chained `.locator()` calls. Raw `>>>` never reaches Playwright.
5. **Frame context resolution order** stays the existing fallback chain: `step.iframeSelector ?? locator.iframeSelector ?? locator.healingProfile.iframeSelector ?? null` (`codegenGenerator.ts:3143-3146`). No new field.
6. **Budgets:** per-frame scan budget so total candidates stay bounded — main frame keeps 500+200/300; each child frame capped (default: 200 regular + 100 shadow, max 3 frames deep, max 10 frames scanned, visible frames only). Exact numbers confirmed at WP-3 design review.
7. **Recorder Laws 1–8 and interaction-type gate unchanged.** Phase 0 gate applies to frame candidates identically.
8. **Comment-out rule** (project CLAUDE.md §6) applies to all edits.

## 5. Success criteria

| # | Criterion |
|---|---|
| S-1 | All existing tests green (except the 65 known pre-existing failures — list unchanged) |
| S-2 | Baseline suite (WP-1/WP-2) passes before any production change lands |
| S-3 | A candidate inside a same-origin iframe is discovered by the heal scan, scored, and produces a frame-scoped selector that resolves to exactly 1 element |
| S-4 | Same for nested iframe (`'#a >> #b'` chain) |
| S-5 | Same for shadow-hosted element inside an iframe (frameChain + shadowHostSelector compose) |
| S-6 | T3-LLM snapshot for a frame-context step contains that frame's elements (not the main frame's) |
| S-7 | Recorder captures a stable 2-level shadow chain (`a >>> b >>> inner`) that verifies unique at capture time |
| S-8 | Healer discovers candidates ≥3 shadow levels deep under stable-host chains, within budget |
| S-9 | FrameStrategy recovers a frame-context step end-to-end through the coordinator without touching non-frame behavior |
| S-10 | Zero changes under `src/widget/`; zero resolver files changed except `recoveryStrategies.ts` (+ its tests) |

## 5b. Mid-phase qualification sweep (post-WP-7B checkpoint, 2026-07-13)

Approver-requested integration checkpoint after WP-7B (first WP to materially change candidate discovery), before starting WP-6.

**Result: PASS.** All 7 Phase 1c suites 100% green (frameContextBaseline 39, buildLocatorExprMatrix 49, frameScan 31, t3llmFrameSnapshot 15, frameShadowPipeline 13, multiHopShadowExec 9, shadowTraversal 12 = 168). rfNodeLocator shadow-css SC-4 green; its only failures are the 3 pre-existing RA-07 baseline (scripts.json patch, unrelated to frame/shadow). Full suite: 62 pre-existing failures unchanged (2767 passed). No ordering/budget regression from the WP-7B discovery change detected. Cleared to proceed to WP-6.

## 6. Qualification requirements

- **Q1c series** (new): scripted qualification against a purpose-built local test page (`tests/fixtures/phase1c-frames.html` + child frame docs) providing: plain iframe, nested iframe, shadow-in-iframe, iframe-in-shadow, 3-level shadow. Run at WP-5 and again at WP-8 (full).
- **Regression:** full `npm test` after every WP; SC-2…SC-9 (1b-ii) and SC-4 (1b-i) must stay green.
- **No live-AUT dependency:** qualification uses local fixtures only (W0 Track 3 remains separately blocked; not a 1c prerequisite).

## 7. Test matrix (minimum)

| Area | Cases |
|---|---|
| NF rules | NF1 swap, NF2 dedupe, NF4 redundant-frame drop — happy + edge (SWITCH MAIN interleave) |
| buildLocatorExpr | {css, testid, role, xpath, id, name, label, placeholder, nth, last, shadow-css} × {no frame, single frame, `>>` chain}; multi-hop shadow-css (WP-7) |
| DOM scanner | frameChain tagging, per-frame budget, visible-frame filter, shadow×frame compose, N-level depth cap |
| pickBestSelector | frame-scoped wrapping per branch; testid/role/placeholder NOT frame-wrapped inside their own frame's scan (Playwright pierces shadow, NOT frames — verify each branch explicitly) |
| scoreCandidates | frameChain passthrough, no score impact from frame tag alone |
| T3-LLM snapshot | spec-string assertions: frame-scoped evaluate emitted when frameContext set |
| FrameStrategy | canHandle gating, recovery success/failure isolation (Law 7) |
| Recorder chain | parser passthrough of multi-hop shadow-css; uniqueness verification logic (via extracted testable helpers where feasible) |

## 8. Definition of Done (Phase 1c)

- ✅ All approved capabilities (WP-1…WP-8) implemented
- ✅ Unit tests added for every new capability (matrix §7)
- ✅ Existing tests remain green (baseline: 65 known failures, unchanged)
- ✅ Q1c qualification suite passes
- ✅ No architectural violations (ADRs, Recorder Laws, Resolver freeze)
- ✅ Public contracts backward compatible (additive fields only)
- ✅ HANDOVER doc + memory updated with Phase 1c completion status

## 8b. Phase Completion Rule (governance — approved 2026-07-12)

A work package is complete **only** after ALL of:
1. Code merged
2. Tests merged
3. Qualification green
4. Documentation updated
5. Project status updated

No WP may start while the previous WP has an open item on this list. Baseline-test WPs (WP-1/WP-2) make **no production code changes**; any genuine defect a baseline test exposes is triaged as a separate finding (fix-or-log per Q0 classification), never silently folded into Phase 1c scope.

## 8c. Defect Isolation Rule (governance — approved 2026-07-12)

During implementation:
1. Work Packages deliver planned functionality only.
2. Baseline-discovered defects are implemented as independent **Maintenance Fixes** (MF-nn), outside the WP numbering.
3. Maintenance Fixes never expand the scope of a Work Package.
4. Each Maintenance Fix has its own regression test and changelog entry.
5. Crash-class defects discovered by baseline tests may be fixed independently without being considered scope creep (approver sign-off still required per fix).

Registered: **MF-01** = F-3 object-frameContext codegen crash guard (approved; sequence: after WP-2, before WP-3). F-1/F-2 deferred to dedicated design discussions. F-4 observation only.

### Maintenance Fix changelog

| MF | Date | Change | Tests | Gate |
|---|---|---|---|---|
| MF-01 ✅ | 2026-07-13 | `typeof === 'string'` guard on `step.frameContext` at the **three** unguarded consumption sites in `codegenGenerator.ts`: needsDiff storeAs pin (~3125), no-diff storeAs pin (~3199), and `generateDebugSpec` fcLiteral bake-in (~3579 — discovered during MF-01 implementation, same crash class `stepFc.replace is not a function`, disclosed & folded in as same-defect). Old lines preserved commented per CLAUDE.md §6. No behavior change for string/null frameContext. | FC-507 flipped (was FIND-103 crash pin) + 2 new MF-01 regressions (NO_DIFF pin path, generateDebugSpec path) | Full suite 62 failed / 2687 passed — pre-existing failure set unchanged |

## 9. Open questions (resolve at WP design reviews, not blockers to freeze)

1. WP-3 exact frame budgets (§4.6 defaults proposed).
2. WP-7: does multi-hop `>>>` require `recorderParser` normalization updates, or does passthrough already cover it? (verify at WP-2 with a failing-test probe)
3. WP-8: FrameStrategy priority slot in the registry relative to `PipelineRetryStrategy` (100) and `HealingStrategy`.
