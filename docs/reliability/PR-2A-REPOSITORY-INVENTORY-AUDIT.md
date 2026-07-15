# PR-2A — Repository Inventory Audit
**Status:** REPORT ONLY — no commits, no code changes (per Platform Readiness Sprint governance)
**Date:** 2026-07-15
**Trigger:** MF-02 revealed that committed code imports source files that are **not tracked in git**. This audit inventories the gap before any subsystem-scale tracking decision (PR-2B).
**Bar being tested:** *Repository Completeness* — a clean clone contains every production source file required by committed code. (Stronger than "tsc passes on the working tree.")

---

## 1. Executive summary

The working tree builds (tsc = 0 errors after MF-02). **A clean clone would NOT build.** The gap is not "a few WIP files" — it is **three layers of untracked artifacts**:

| Layer | What | Count | Consequence on clean clone |
|---|---|---|---|
| L1 — Source | Production `.ts` imported by committed code | **15 files** (+`widgetEvidence.ts`, now tracked via MF-02) | Build fails — missing modules |
| L2 — Tests | Widget test suite (`src/widget/__tests__/`) | **6 files, 143 tests** | Widget subsystem has no committed validation |
| L3 — Governance | ADRs + most `docs/` (gitignored: `.gitignore:55 docs/`) | ADR-001/002 + others | Frozen governance not in version control |

**History check:** these files were **never tracked** (`git log --all -- src/widget/widgetAnalyzer.ts` is empty). This is *never-added*, not *removed*. No history rewrite is involved in either resolution path.

## 2. L1 — Untracked source inventory (the build-critical set)

### 2a. Direct dependencies of committed code (the "surface")

| Untracked file | Imported by (committed/tracked) | Breaks without it | Classification |
|---|---|---|---|
| `src/utils/shadowBridge.ts` | `codegenGenerator.ts` **+ every generated spec** (`__shadowEval`) | All spec generation / execution | **Production** (self-labeled "temporary P0 Integration adapter"; ADR-006-adjacent) |
| `src/utils/llmClient.ts` | `ui/routes/healing.routes.ts` (T4-LLM) | T4-LLM healing endpoint | **Production** (dep `openai ^6.45.0` present in tracked package.json) |
| `src/widget/widgetAnalyzer.ts` | `utils/recorderParser.ts` (`analyzeWidget`) | Recorder parse path | **Production** (Widget Platform public API, ADR-001) |
| `src/widget/types/widgetModel.ts` | `data/types.ts` + `recorderParser.ts` | Type resolution across recorder + data model | **Production** |
| `src/widget/types/widgetEvidence.ts` | `data/types.ts` + `recorderParser.ts` | (same) | **Production** — ⚠️ **already committed in MF-02** (needed the FrameworkHints re-export) |

### 2b. Transitive closure (widget-internal — imported by 2a + the L2 tests, not directly by committed code)

| Untracked file | Classification |
|---|---|
| `src/widget/widgetDecisionEngine.ts` | Production (Decision Engine, ADR-001 Law 5) |
| `src/widget/widgetDecisionPolicy.ts` | Production (`DEFAULT_WIDGET_DECISION_POLICY`) |
| `src/widget/types/widgetContribution.ts` | Production (type) |
| `src/widget/types/widgetDecisionResult.ts` | Production (type) |
| `src/widget/providers/toggleProvider.ts` | Production (ADR-001 provider) |
| `src/widget/providers/starRatingProvider.ts` | Production (provider) |
| `src/widget/providers/multiSelectProvider.ts` | Production (provider) |
| `src/widget/providers/richTextProvider.ts` | Production (provider) |
| `src/widget/telemetry/widgetClassificationEmitter.ts` | Production (ADR-002; the file MF-02's `_topFrameworkHint` fix serves) |
| `src/widget/telemetry/widgetClassificationEvent.ts` | Production (ADR-002 event schema) |
| `src/widget/telemetry/widgetTelemetrySink.ts` | Production (NDJSON/Memory/NoOp/Console sinks) |

**None are generated. None are experimental scratch.** All are production modules with passing tests and ADR coverage.

## 3. L2 — Untracked tests

`src/widget/__tests__/` — **6 files, 143 passing tests** (recorderIntegration, performanceBenchmark, architectureValidation, provider tests, decision-engine tests). These validate the L1 widget module and enforce ADR-001's 5 laws (`architectureValidation.test.ts`). Untracked → a clean clone has the widget code (if L1 tracked) but not its guardrail tests.

## 4. L3 — Untracked governance

`.gitignore:55` ignores `docs/`. 72 docs are tracked (force-added — the Phase 1 governance set + Phase 1c specs). **ADR-001 and ADR-002 are NOT among them** (`git ls-files docs/reliability/adr/` is empty). The Widget Platform's frozen ADRs — treated as authoritative throughout Phase 1 — are not in version control. (The 8-ADR index in `PHASE-1-FINAL-ARCHITECTURE.md` references files a clean clone would lack.)

## 5. Repository-intent evidence (objective, not inferred)

Signals that the L1/L2 set is *intended production code that was simply never `git add`-ed*:
1. **Imported by committed code** (§2a) — the tracked build path requires them.
2. **143 passing tests** exercise them (§3).
3. **ADR-001 / ADR-002** describe the subsystem as a frozen bounded context.
4. **Phase 2B documentation** + `WIDGET-PLATFORM-STATUS.md` treat it as existing.
5. **`PHASE-1-FINAL-ARCHITECTURE.md`** lists Widget Intelligence as one of three bounded contexts.
6. **package.json** (tracked) already carries `openai` for `llmClient`.

Counter-signals (reasons for caution, not reversal):
- `shadowBridge.ts` self-describes as a **"temporary enablement adapter, not the final runtime"** — production-wired but explicitly interim.
- The Widget Platform is under **Operational Hold** (W0 Track 3 pending). Tracking the code does not lift the hold, but it does put held-status code into history.

## 6. What this audit does NOT decide (ownership — governance, not technical)

Whether to **track** (PR-2B Option A) or **remove all references** (PR-2B Option B) requires:
- Confirmation these files are the intended implementation (not another contributor's abandoned/parallel branch).
- Owner sign-off for a subsystem-scale tracking commit, given Operational Hold status.

This audit provides the evidence; it does not make the call.

## 7. Recommended PR-2B options (for decision, not executed here)

- **Option A — Track the subsystem (recommended if owner confirms intent).** One (or a few) atomic "Repository Integrity: track Widget Intelligence + runtime adapters" commits: `git add` the 15 L1 files + 6 L2 tests as-is (no content change), and force-add ADR-001/002 (L3). Result: clean clone builds **and** carries the guardrail tests + governance. This is what genuinely closes PR-1.
- **Option B — Remove all references.** Back out committed imports of the widget module + llmClient + shadowBridge from `recorderParser.ts`, `types.ts`, `codegenGenerator.ts`, `healing.routes.ts`. Far larger blast radius; reverses approved Phase-2B/ADR-001/002 work; **not recommended** on current evidence.
- **No middle path** — partial tracking (the current 1/16 state from MF-02) is the worst outcome and must not be left as the resting state.

## 8. Open questions (blocking PR-2B)

1. **Ownership:** are these files your intended implementation, or another active/abandoned workstream?
2. If Option A: **scope** — track L1 only, or L1+L2 (tests) +L3 (ADRs) together? (Recommend all three — completeness includes tests and governance.)
3. **`.gitignore docs/`** — is ignoring `docs/` intentional (docs force-added case-by-case), or should the ADR/governance directories be un-ignored so they can't drift out of version control again?
4. **PR-1 completion** is defined as: *clean clone builds*. It is met only after PR-2B Option A (or B) lands. Confirm this acceptance criterion.

---

*No files were committed or modified in producing this audit. MF-02 (`widgetEvidence.ts` + type surface) stands unchanged. The remaining 15 L1 files, 6 L2 tests, and L3 ADRs remain untracked pending the PR-2B decision.*
