# Element Reliability Platform — Phase 2 Charter
**Status:** DRAFT — execution contract for Phase 2 (not started; gated on P0-A)
**Date:** 2026-07-14
**Predecessor:** Phase 1 COMPLETE & FROZEN (`PHASE-1-FINAL-ARCHITECTURE.md`)
**Governance:** every WP/MF in this phase must satisfy `ARCHITECTURE-CONFORMANCE-CHECKLIST.md`

---

## 1. Mission

**Phase 1 theme:** *"Build a reliable engine."* — done.
**Phase 2 theme:** ***"Prove, measure, and govern the engine before making it smarter."***

Phase 1 delivered a technically capable engine validated on controlled fixtures. Phase 2's job is to turn that engine into a **platform**: operationally validated on real applications, measurable, governable, and — only then — made smarter using production evidence. The differentiator is no longer another healing algorithm; it is trust, measurement, governance, and safe enterprise operation.

## 2. Guiding Principle (new for Phase 2)

### Evidence Before Intelligence

> No new heuristic, AI model, ranking signal, provider, locator type, or healing strategy is accepted unless supported by at least one of:
> 1. **operational telemetry**, 2. **production dataset**, 3. **qualification evidence**, or 4. **a documented customer/production issue**.

This is added to the conformance checklist for the duration of Phase 2. It converts "we think this would help" into "the data shows this is where we're weak."

## 3. Two Tracks

### Track A — Operationalization
**Goal:** prove Phase 1 works in production.
**Contains:** P0 (prepare) · W0 Track 3 (real recording) · telemetry wiring · analytics · dataset accretion.
**Success metric:** *we understand how the engine behaves in the real world* — heal success %, tier usage, framework-level reliability, locator stability distribution.

### Track B — Intelligence
**Goal:** improve the engine using Track A's evidence.
**Contains:** policy engine (governance) · baseline-dataset-driven ranking · widget intelligence resumption · AI/vision/semantic maturation.
**Success metric:** *the engine gets smarter because we know where it's weak* — every improvement traces to a Track A signal.

**Track B does not begin until Track A has produced the evidence a given Track B item needs.** (Track B policy work — governance — may begin earlier, as it constrains rather than requires evidence; see §6.)

## 4. P0 Exit Criteria (gate for ALL Phase 2 work)

### P0-A — Blocking (no Phase 2 implementation starts until these are done)
- [ ] **Green tsc build** — resolve the 13 pre-existing errors (widget/resolver telemetry: `shadowComparison` on `ResolutionTelemetry`, `componentName`/`library` on `FrameworkHints`). Track as MF-02.
- [ ] **Reconcile working-tree WIP** — the unstaged changes in `codegenGenerator.ts`, `types.ts`, `recorderParser.ts`, `telemetrySink.ts`, `run-spawner.ts`, resolver docs, page-models. Land, revert, or continue — with owner sign-off. They must not sit indefinitely.

### P0-B — Parallel (influence recorder behavior; do NOT block build/operationalization)
- [ ] **F-1 design discussion** — N9 collapses consecutive SWITCH FRAMEs to different *anonymous* frames.
- [ ] **F-2 design discussion** — NF1 swaps legitimate pre-switch actions across frame boundaries.
- (Both in `docs/superpowers/specs/2026-07-12-phase1c-wp1-findings.md`.)

## 5. Critical Path (organizational, not engineering)

The long pole of Phase 2 is **not** code. It is access:

```
   [P0-A: Green build + WIP reconciled]
                │
                ▼
   Recorder extension deployed on a real machine
                │
                ▼
   A tester + a real AUT (across frameworks)
                │
                ▼
   W0 Track 3 — first real WidgetClassification + heal events
                │
                ▼
   Operational dataset accretes  ──►  Analytics become meaningful  ──►  Intelligence gets evidence
```

**Implication:** analytics (P2) and dataset (P4) cannot mature until real events flow. Surface this dependency **now** — it is a people/access commitment (per the standing constraint that real-app testing runs on a remote machine), not something to discover at W0 kickoff.

**Schema-first rule (irreversible if skipped):** the operational **event schema must be designed and wired BEFORE W0 Track 3 begins**. Production events captured in the wrong shape — or not captured — are lost forever. The baseline dataset (P4) begins accreting on day one of operational validation, not later.

## 6. Reuse Map (extend existing assets — do NOT build parallel systems)

Per "reuse before invent," most of Phase 2 executes *deferred, already-designed* roadmaps rather than net-new systems:

| Phase 2 need | Existing asset to extend | Notes |
|---|---|---|
| **Analytics / Healing dashboard** | **Locator Health tab** (`panel-locator-health`, `GET /api/locator-health`, `data/healing-log.ndjson`, `Locator.healingStats`) + **`flakinessEngine`** + **Test Intelligence Dashboard** | Extend these views; no "Dashboard v2". |
| **Telemetry wiring** | Widget `WidgetClassificationEmitter` / `defaultWidgetEmitter` (built, **not yet wired** — W1.0 Sprint 2) + resolver `telemetrySink` / `persistingTelemetryEmitter` | Wire after Track 3 produces real data (ADR-002 Decision 1: emit only at persistence boundary). |
| **Policy engine (P3)** | **Resolver ADR-005 (policy governance)** + **M6 (Policy Simulator)** | Healing policies live here. **Must NOT reopen the widget chain** — ADR-002 froze it to terminate at the Capability Report (no widget policy/recommendation engine). |
| **Baseline dataset (P4)** | **Resolver M5 (Baseline Dataset / G10B)** | Unify, don't fragment — see §7 open question. |
| **Canary / A-B healing (P7)** | **Resolver M4 (Shadow/Canary / G10A)** + **ADR-006 (runtime execution abstraction, approved-deferred, gates on M4)** | |
| **Widget intelligence (P6)** | Frozen **W1.x roadmap** (W0 Track 3 → W1.0 Sprint 2 → W1.1 → W1.2 Capability Report → W1.3 → Phase 2C) | Resume in order; Operational Hold lifts when Track 3 lands. |

**Key insight:** Track B intelligence is largely *executing the deferred Resolver M4–M6 roadmap + Widget W1.x*, not inventing new subsystems.

## 7. Open design question for P1 (resolve before schema freeze)

There are currently **three telemetry streams**: `healing-log.ndjson` (heal cascade), resolver `telemetrySink`, and the widget NDJSON sink. Phase 2 must decide: **one unified operational dataset**, or three streams with a common correlation key? Decide before wiring (§5 schema-first) so the P4 dataset has a single, queryable shape. Apply "one canonical producer" to *data*, not just code.

## 8. Success Metrics (platform, not feature count)

Phase 2 is successful when we can answer, from real data:
- **Reliability:** heal success %, T1/T2/T3/T4 tier usage, average confidence, manual-approval rate, promotion rate.
- **Locator quality:** per-locator stability class (stable / medium-risk / high-risk).
- **Framework performance:** reliability % per framework (React / Angular / Vue / PrimeNG / Material / Ant / Salesforce / SAP / banking portals).
- **Structural stats:** average shadow depth, frame depth, widget complexity.
- **Governance:** policies enforced, approvals audited, AI usage gated by environment.
- **Adoption:** teams trust and use it — the ultimate metric.

Explicitly **not** a success metric: number of new locator types, providers, heuristics, or models added.

## 9. Scope Boundary (Phase 1 is a released platform)

- **Defects** → tracked Maintenance Fixes (own tests + changelog).
- **New capabilities** → Phase 2 Work Packages (baseline-first, qualification-gated).
- **ADRs** → amend only when genuinely necessary, with approval.
- **Do NOT reopen Phase 1 decisions.** Treat the engine as released; change it only through MFs and Phase 2 WPs.

## 10. What Phase 2 does NOT do (until evidence exists)

No new locator type, heuristic, provider, AI model, or healing strategy — until Track A produces the evidence for it (§2). Optimizing intelligence without production telemetry is optimizing blind.

---

*This charter is the Phase 2 equivalent of the Phase 1 handoff + architecture docs: an execution contract, a dependency graph, a scope boundary, and a governance baseline. It is a draft until P0-A is cleared and the P1 schema decision (§7) is made.*
