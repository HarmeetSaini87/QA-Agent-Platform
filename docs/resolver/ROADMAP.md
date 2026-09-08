# Element Resolution Platform — Post-v1.0 Roadmap

> Platform v1.0 Engineering declared complete at commit `352681b`.  
> The team transitions from **platform team** to **product team**.  
> All future milestones are driven by real telemetry, not synthetic benchmarks.

---

## Milestone 4 — Operational Qualification

**Objective:** Prove Platform v1.0 in production-like conditions.  
**Gates:** G1–G9, G10A  
**Deliverable:** Qualification Report

### Stage 0 — Q0 Telemetry Readiness Gate (prerequisite)

Before Shadow Mode begins, Q0 must pass. Q0 is a reusable release gate — every future resolver release must also pass Q0 before entering Smoke.

Q0 has four sections (see `docs/resolver/qualification/Q0-DEFINITION-OF-DONE.md`):

- **A — Runtime Wiring**: RESOLVER_MODE reaches child process, bridge constructs once
- **B — Telemetry Integrity**: `ResolutionEvents == eligible execution opportunities` (Q0 Invariant 1)
- **C — Intelligence Pipeline**: Metrics, observations, recommendations execute without exception
- **D — Behavioral Safety**: Shadow Mode behaviorally invisible — zero execution impact

On pass: remove Q0_DIAGNOSTIC logs, complete and commit `QUALIFICATION-READY.md`, save Golden Q0 record to `docs/resolver/qualification/history/Q0-001/`.

### Stage 1 — Shadow Mode (≥ 7 days)

The resolver runs alongside legacy execution but **never controls it**.  
Legacy locator is authoritative. Resolver predicts silently and emits telemetry only.

```
Legacy Locator
      ↓
   Actual Click (authoritative)

Resolver Pipeline
      ↓
   Telemetry Only (predict mode)
```

This produces a side-by-side comparison dataset without any execution risk.  
G1–G9 and G10A are evaluated at the end of the shadow window.

**G10A checkpoint:** Randomly sample 100 decisions from the shadow stream. Verify all 8 traceability fields are present and reconstructable. This must pass before advancing to Canary.

### Stage 2 — Canary (≥ 3 days)

Select a bounded project (e.g., 5 engineers, 100–300 tests, one application).  
`resolverEnabled: true` controls execution for 10% of test runs.

Monitor continuously:

- G1 success rate
- G4/G5 latency
- G9 failure rate
- Telemetry volume and write health (G6)

### Stage 3 — Default Rollout

After Canary gates are green, set `resolverEnabled: true` as the project default.  
Re-evaluate the full G1–G9 gate after 30 days of default execution.

### Deliverable — Qualification Report

Generated after Shadow Mode completes. Fields:

```
Platform v1.0 Qualification Report

Commit:                352681b
Shadow Mode Duration:  14 days
Telemetry Events:      [actual count]
Resolver Success:      [G1 value]
Ambiguity Rate:        [G3 value]
Recovery Rate:         [G2 value]
Latency p90 / p99:     [G4 / G5 values]
Explainability (G10A): [pass/fail + 100/100 count]
Recommendation Precision (G11): Pending (M6)

Result: OPERATIONAL QUALIFICATION PASSED / FAILED
```

---

## Milestone 5 — Replay Infrastructure

**Objective:** Create the reference dataset that makes policy evolution safe.  
**Gates:** G10B  
**Deliverable:** Baseline Dataset v1 + Replay Engine

### Baseline Dataset

Collect 7–30 days of post-Canary production telemetry.  
Freeze it. Tag it `resolver-baseline-v1`.  
Store at `data/telemetry/baseline/v1/`.

This dataset is the platform's equivalent of a golden regression corpus.  
Every future policy change must replay against it.

### Replay Engine

A standalone script that runs the full Intelligence Pipeline over the Baseline Dataset  
and emits a structured comparison report.

```
scripts/replay-baseline.ts

Input:   data/telemetry/baseline/v1/
Output:  docs/resolver/replay-reports/YYYY-MM-DD-policy-comparison.md

Fields:
  - Policy versions compared (old / new)
  - AggregateStats delta
  - ResolutionMetrics delta (per field)
  - Observations: added / removed / severity changes
  - Recommendations: added / removed / impact changes
  - G10B fidelity check result
```

### G10B — Replay Gate

Run the Intelligence Pipeline twice over the frozen Baseline Dataset.  
Zero divergence required across both runs (determinism check).  
Then compare current-policy output vs prior-policy output to establish the baseline reading.

---

## Milestone 6 — Policy Evolution

**Objective:** Introduce governed policy changes driven by telemetry evidence.  
**Gates:** G11 (ongoing KPI, not binary)  
**Deliverables:** Policy Simulator, PolicyChange workflow, G11 tracking

### Policy Simulator

Before any live policy change, compare policies on the Baseline Dataset:

```
Policy A → Replay Baseline → MetricsA / ObservationsA / RecommendationsA
                                          ↕ compare
Policy B → Replay Baseline → MetricsB / ObservationsB / RecommendationsB
```

Humans choose. No live risk. The simulator runs on the Baseline Dataset,  
never on live production traffic.

### PolicyChange Workflow

A `PolicyChange` record is created for every approved policy update:

```
Recommendation[]
      ↓
Human Review
      ↓
PolicyChange record (immutable)
      ↓
Policy Simulator run (before/after comparison)
      ↓
Approved → new policy version deployed
```

### G11 — Recommendation Precision Tracking

Once humans begin reviewing `Recommendation[]` outputs through the PolicyChange workflow,  
track accept / reject / defer / false-positive outcomes per recommendation.

Target: Precision ≥ 70% after first 50 reviews.  
Mature target: Precision ≥ 85% after 200 reviews.

G11 is an ongoing KPI for the Intelligence Platform, not a deployment gate.

---

## Milestone Gate Summary

| Milestone | Gates | Key Deliverable |
|---|---|---|
| M4 — Operational Qualification | G1–G9, G10A | Qualification Report |
| M5 — Replay Infrastructure | G10B | Baseline Dataset v1 + Replay Engine |
| M6 — Policy Evolution | G11 (KPI) | Policy Simulator + PolicyChange records |

---

## Post-Qualification: Runtime Execution Abstraction (ADR-006)

**Gate:** M4 Operational Qualification complete (G1–G10A passed, Qualification Report approved)

**Architectural intent (see ADR-006):** Generated specifications currently emit raw Playwright statements for ~80 keyword types. No common execution abstraction exists for the majority of keyword types. This distributes runtime concerns (resolution mode, telemetry, policy) across generated code, making cross-cutting execution behaviour impossible to introduce cleanly.

**Decision:** Runtime behaviour belongs to the execution runtime, not to generated artifacts. Generated specs SHALL call a runtime interface (`click(page, step)`, `fill(page, step)`, etc.). The execution runtime owns `ExecutionContext`, `ResolutionCoordinator`, `PersistingTelemetryEmitter`, and `ResolverMode` routing.

**Implementation is deferred.** Do not begin until the gate above is satisfied.

---

## What is NOT on this roadmap

| Item | Reason deferred |
|---|---|
| Adaptive (self-modifying) policies | Requires Baseline Dataset + Policy Simulator first |
| Phase 6 Policy Evolution (full implementation) | Follows M5; data must exist before governance |
| Track 4 DOM capability matrix | Deferred until real telemetry reveals actual gap areas |
| Golden Tests (framework fixtures) | Valuable post-M4 when production patterns are known |
| `ShadowComparison` element-level agreement | v1.1; gate: ≥30 days shadow telemetry showing disagreement worth investigating |

### v1.1 Backlog — ShadowComparison Agreement Model

Current `shadowComparison.selectorMatch` is a boolean (`legacySelector === predictedSelector`).  
This undercounts agreement: CSS `button.save` and `getByRole('button', {name:'Save'})` resolve  
to the same DOM node but `selectorMatch` reports `false`.

Target schema for v1.1 (requires live DOM access during Shadow execution):

```ts
interface ShadowComparison {
  legacySelector:    string;
  predictedSelector: string | null;
  agreement:
    | 'IDENTICAL_SELECTOR'   // same string — strongest
    | 'SAME_ELEMENT'         // different selectors, same resolved DOM node
    | 'DIFFERENT_ELEMENT'    // different selectors, different DOM nodes
    | 'UNRESOLVED';          // resolver failed to predict
}
```

Enables two separate KPIs:

| KPI | Formula | Meaning |
|---|---|---|
| Selector Agreement | `IDENTICAL_SELECTOR / total` | Resolver picks identical locator |
| Element Agreement | `(IDENTICAL_SELECTOR + SAME_ELEMENT) / total` | Operationally meaningful accuracy |

**Implementation gate:** Defer until Shadow Mode has ≥30 days of telemetry and  
`selectorMatch` data shows meaningful disagreement worth investigating at element level.

---

## Design Principle

> Do not optimize based on synthetic benchmarks anymore.  
> Optimize based on real telemetry.

That is exactly why Phases 5A–5C were built.  
Every decision from this point forward is grounded in evidence from `data/telemetry/resolution/`.
