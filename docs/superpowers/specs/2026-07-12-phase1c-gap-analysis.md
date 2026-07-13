# Phase 1c — Gap Analysis (Engineering Report)
**Date:** 2026-07-12
**Phase title (revised):** Phase 1c — Frame-Aware Healing & Advanced Shadow Reliability
**Status:** ✅ APPROVED & FROZEN 2026-07-12 — input to `2026-07-12-phase1c-implementation-spec.md`
**Method:** Direct code review of `content_script.js`, `recorderParser.ts`, `codegenGenerator.ts`, `healingEngine.ts`, `recoveryStrategies.ts`, `healing.routes.ts`, all `__tests__` directories. No behavior was executed; all findings cite file/line evidence.

---

## 1. Why this document exists

The HANDOVER-2026-07-11 Phase 1c scope table assumed iframe support was largely missing. Code review shows the **recorder and codegen sides already ship mature same-origin iframe support** (G1/G2 goals, pre-Phase-0). Phase 1c is therefore NOT "add iframe support" — it is **"complete iframe-aware healing and qualification."** This report captures the verified current state and the true remaining gaps.

### Corrections to HANDOVER-2026-07-11
| Handover claim | Reality |
|---|---|
| "content_script.js does not pierce cross-origin iframes… Need to identify and scope iframe-hosted element captures" | Same-origin iframe capture fully shipped: per-frame injection, `_selfFrameCtx`, nested-frame recursive injection (G2), auto SWITCH FRAME/MAIN emit, frame selector priority (`#id` → `[name]` → `[src*=]`). Cross-origin remains impossible by browser security model (known issue, by design). |
| "Frame-switching via `page.frames()` must be built into the generated spec" | Generated spec already builds chained `page.frameLocator()` roots from `frameContext` (incl. `>>` nested chains) for primary locators, T2 heal, heal-gate patches, and RF keywords. |
| Heal route path `src/routes/heal.routes.ts` | Actual path: `src/ui/routes/healing.routes.ts`. |
| Cascade described as T1→T2→T3(DOM scan)→T4 | Runtime cascade in generated spec is **T1 → T2 (`__tryAlts`) → T3-LLM (`__tryT3LLMHeal`) → T4 non-blocking**. Deterministic `scoreCandidates` T3 runs (a) server-side in `/api/heal` when callers POST candidates, and (b) in the Resolver's `HealingStrategy` via live `page.evaluate(DOM_SCAN_SCRIPT)`. Prescan (`beforeAll`) feeds `/api/prescan` → page models. |

---

## 2. Current Capability Matrix (verified)

| Capability | Recorder | Parser | Codegen | Healer (T3 scan) | T3-LLM | Resolver | Tests |
|---|---|---|---|---|---|---|---|
| Top-frame light DOM | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Shadow DOM L1 (stable host) | ✅ `snapshotElement` → `shadowHostSelector` (770-791) | ✅ `shadow-css` passthrough | ✅ chained `.locator()` (114-122) | ✅ L1 scan (340-367) | ❌ light DOM only | ➖ inherits healer | ✅ SC-4, SC-2–SC-9 |
| Shadow DOM L2 (nested) | ❌ single outermost host only | ✅ | ✅ | ✅ L2 scan (372-388) | ❌ | ➖ | ✅ (IIFE string tests) |
| Shadow DOM L3+ / ambiguous host | ❌ | — | ✅ (format-agnostic) | ❌ capped at L2; `bestHostSel → null` skips | ❌ | ➖ | ❌ |
| Same-origin iframe | ✅ G1 (per-frame inject, ctx tagging) | ✅ NF1/NF2/NF4 + `frameContext` propagation | ✅ `frameLocator` root (69-74) | ❌ **zero frame code** | ❌ main frame | ❌ FrameStrategy deferred (line 18) | ❌ **zero tests** |
| Nested iframe | ✅ G2 (recursive inject) | ✅ | ✅ `>>` chain reduce | ❌ | ❌ | ❌ | ❌ |
| iframe → shadow | ✅ structurally (frame-local shadow logic) | ✅ | ✅ frame root + shadow-css compose | ❌ | ❌ | ❌ | ❌ |
| Shadow → iframe | N/A — an iframe inside a shadow root hosts its own document; content script injection covers it as a frame; needs validation | — | ✅ structurally | ❌ | ❌ | ❌ | ❌ |
| T2 heal frame-scoped | — | — | ✅ `__tryAlts`/`__buildLoc` take `iframeCtx` incl. `>>` chains (2463-2465, 3141-3151) | — | — | — | ❌ |
| Heal-gate frame patch (debugger/T4) | — | — | ✅ `__patchedFc_N` (3713-4097) | — | — | — | ❌ |

Key evidence lines: `codegenGenerator.ts:69-74` (frame chain root), `:114-122` (shadow-css under frame root), `:2640-2666` (T3-LLM main-frame snapshot), `:2797/2916` (prescan `page.evaluate(__DOM_SCAN)`); `healingEngine.ts:340-388` (shadow L1/L2), zero `frame` matches file-wide; `recoveryStrategies.ts:18` (FrameStrategy deferred), `:225` (`ctx.page.evaluate`); `types.ts:591-592,679` (`iframeSelector`/`frameContext` fields).

---

## 3. Verified Gaps

### G-1 — Healer DOM scan is main-frame only ⟵ core functional gap
- **Existing:** `DOM_SCANNER_IIFE` (`healingEngine.ts:294+`) scans one document: 500 regular + L1/L2 shadow candidates. Callers: prescan (`codegenGenerator.ts:2797,2916` via `page.evaluate`) and resolver `HealingStrategy` (`recoveryStrategies.ts:225` via `ctx.page.evaluate`). `page.evaluate` executes in the main frame's JS context; iframe documents are unreachable from it.
- **Missing:** per-frame scanning. Elements inside iframes can never appear as T3 candidates, so any step whose element lives in an iframe cannot be deterministically healed.
- **Affected:** `healingEngine.ts` (`DomCandidate` + `pickBestSelector`), `codegenGenerator.ts` (prescan loop), `recoveryStrategies.ts` (HealingStrategy), `healing.routes.ts` (candidate passthrough — likely no change if candidates carry frame tags).
- **Dependencies:** none (first implementation gap). Design decision required: scan orchestration lives in the **caller** (Playwright `page.frames()` / chained `frameLocator` iteration), not inside the IIFE — the IIFE stays document-scoped and frame-agnostic; callers tag results with the frame chain.
- **Risk:** MEDIUM. Additive `DomCandidate.frameChain?: string | null` mirrors the Phase 1b-ii `shadowHostSelector` pattern. Danger points: candidate budget inflation on frame-heavy pages (needs per-frame budget), invisible/analytics frames (reuse recorder's visibility filter logic), `pickBestSelector` must scope wrapped selectors to the frame chain without breaking non-frame candidates.
- **Test impact:** new IIFE-string tests + caller orchestration tests + scoring passthrough tests (frame tag preserved through `scoreCandidates` → proposal).

### G-2 — T3-LLM snapshot is main-frame, light-DOM only
- **Existing:** inline `page.evaluate` in `__tryT3LLMHeal` (`codegenGenerator.ts:2640-2666`) — `document.querySelectorAll` over 300 elements, no shadow, no frames.
- **Missing:** when the failed step has `frameContext`, snapshot the correct frame; include shadow-hosted elements (parity with `DOM_SCANNER_IIFE`).
- **Affected:** `codegenGenerator.ts` only (generated-spec helper). Server side (`/api/heal-t3`) unchanged — receives the same JSON shape.
- **Dependencies:** G-1's frame-iteration pattern (reuse, don't reinvent).
- **Risk:** LOW-MEDIUM. Generated-string code (no type checking); snapshot size budget must hold (12 000-char truncation exists).
- **Test impact:** generated-spec string assertions (pattern used by SC-2 tests).

### G-3 — Shadow + iframe heal composition unvalidated
- **Existing:** `buildLocatorExpr` already composes `frameLocator` root with `shadow-css` chained locators — the **execution** side works. What's missing is the **scan** side producing a shadow candidate tagged with a frame chain.
- **Missing:** integration validation that a candidate `{frameChain, shadowHostSelector}` round-trips scan → score → `pickBestSelector` → `shadow-css` + frame-scoped write-back → executable locator.
- **Affected:** no new modules — emerges from G-1 + existing codegen.
- **Dependencies:** G-1, G-2.
- **Risk:** LOW (integration-level; unit pieces individually tested).
- **Test impact:** end-to-end unit chain tests; qualification scenario.

### G-4 — Shadow depth capped at L2; ambiguous hosts skipped
- **Existing:** healer scans exactly L1 (`healingEngine.ts:340-367`) + L2 (`:372-388`); `bestHostSel` returns null for hosts lacking stable `data-testid`/`#id` → host subtree skipped (1b-ii spec line 79, explicit deferral to 1c).
- **Missing:** generalized N-level traversal with budget cap; strategy for ambiguous hosts (e.g., positional host path or host-chain composition) that does NOT violate determinism.
- **Affected:** `healingEngine.ts` (IIFE restructure L1/L2 blocks → loop/recursion), `pickBestSelector` (multi-hop `>>>` chains?), `codegenGenerator.ts` `buildLocatorExpr` shadow-css (currently splits on FIRST ` >>> ` — multi-hop needs split-all).
- **Dependencies:** independent of G-1/G-2/G-3 but touches the same IIFE — implement after G-1 to avoid merge churn.
- **Risk:** HIGH (relative). Touches scoring-input surface; ambiguous-host selectors risk violating "never silently wrong". The 1b-ii decision to skip unstable hosts was deliberate — any relaxation needs explicit acceptance criteria in the spec, defaulting to "skip stays; N-level only for stable-host chains".
- **Test impact:** new IIFE tests (L3 nesting, budget ceiling), `buildLocatorExpr` multi-hop tests, regression of SC-6–SC-9.

### G-5 — Recorder captures only outermost shadow host (no nested chain)
- **Existing:** `snapshotElement` walks the root chain and takes the FIRST ShadowRoot's host (`content_script.js:770-791`); `buildUniversalAlternatives` emits single-hop `host >>> inner`.
- **Missing:** capture full host chain (`hostA >>> hostB >>> inner`) for elements nested ≥2 shadow roots deep, with per-hop stable-host verification and uniqueness checks (`countMatchesShadow` currently single-hop).
- **Affected:** `content_script.js` (`snapshotElement`, `bestStableHostSelector` loop, `countMatchesShadow`, `tryCandidate` shadow branch), `codegenGenerator.ts` `buildLocatorExpr` multi-hop (shared with G-4).
- **Dependencies:** G-4's multi-hop locator format decision (storage format shared: `a >>> b >>> c`).
- **Risk:** MEDIUM. Recorder is v1.0-frozen territory — changes must respect Recorder Laws (generator generates, providers observe); purely additive extension of the existing shadow path.
- **Test impact:** parser passthrough tests, codegen multi-hop tests; recorder JS itself has no unit harness (validated via qualification recording — same limitation as 1b-i).

### G-6 — Zero iframe test coverage (existing machinery unprotected)
- **Existing:** NF1/NF2/NF4 frame normalization, `frameContext` propagation, `buildLocatorExpr` frame chains, SWITCH FRAME codegen, T2 frame-scoped heal — **none of it has a single test** (grep across all `__tests__`: 0 iframe/frameLocator hits).
- **Missing:** baseline tests locking current behavior BEFORE any Phase 1c change.
- **Affected:** new test files only. Zero production-code risk.
- **Dependencies:** none. **Must be first.**
- **Risk:** NONE (additive tests). Caveat: may EXPOSE latent defects in untested machinery — if so, each becomes a separate finding (fix-or-log decision per Q0 classification rules), not silent scope creep.
- **Test impact:** new `frameContext` suite: NF1/NF2/NF4 unit tests, `buildLocatorExpr(type, sel, frameCtx)` matrix, SWITCH FRAME spec-string tests.

### G-7 — `buildLocatorExpr` frame+shadow combo untested
- **Existing:** `rfNodeLocator.test.ts` covers shadow-css WITHOUT frameCtx; no test passes both.
- **Missing:** matrix tests: every selectorType × frameCtx (single + `>>` chain) × shadow-css.
- **Dependencies:** none (can merge into G-6 work package).
- **Risk:** NONE.
- **Test impact:** extends `rfNodeLocator.test.ts` (or new file).

### G-8 — Resolver FrameStrategy deferred
- **Existing:** `recoveryStrategies.ts:18` explicitly defers FrameStrategy; `HealingStrategy` main-frame only; registry designed for plug-in strategies (Laws 6/7 compliant).
- **Missing:** FrameStrategy that (a) detects the step's `frameContext`, (b) runs the (G-1) frame-aware scan in the right frame, (c) feeds the standard evidence pipeline.
- **Affected:** `recoveryStrategies.ts` (+ registry), possibly `resolutionCoordinator.ts` context plumb-through.
- **Dependencies:** G-1 (hard), G-3 (validation). **Last.**
- **Risk:** MEDIUM. Resolver Platform is v1.0-frozen — this is a registry-sanctioned extension point, but ADR review of the strategy contract is required before merge (no coordinator redesign).
- **Test impact:** strategy unit tests (mock Page), coordinator integration test.

---

## 4. Recommended Implementation Order (frozen)

| Order | Gap | Rationale | Risk |
|---|---|---|---|
| 1 | G-6 | Lock current behavior with tests before changing implementation | None |
| 2 | G-7 | Validate existing frameLocator + shadow composition; prevent regressions | None |
| 3 | G-1 | Frame-aware DOM scanning — the core functional gap | Medium |
| 4 | G-2 | Extend T3-LLM snapshot once scanning is frame-aware | Low-Med |
| 5 | G-3 | Shadow+iframe healing emerges from G-1/G-2; integration validation only | Low |
| 6 | G-5 | Recorder nested-shadow host chain | Medium |
| 7 | G-4 | Generalize shadow depth + ambiguous host policy | High |
| 8 | G-8 | Enable FrameStrategy in Resolution Coordinator once capabilities exist | Medium |

## 5. Known constraints carried into the spec
- Cross-origin iframes: out of scope permanently (browser security model).
- `DOM_SCANNER_IIFE` stays a string constant this phase (extraction to compiled `.js` remains WS-6/tech-debt item — do not bundle into 1c).
- `Locator.iframeSelector` vs `Locator.frameContext` dual fields: keep both (backward compat); G-1 must read via the existing fallback chain (`codegenGenerator.ts:3143-3146`), not introduce a third field.
- 65 pre-existing failing tests: unchanged baseline; Phase 1c introduces zero new failures.
