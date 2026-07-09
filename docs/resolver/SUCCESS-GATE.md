# Element Resolution Platform — Production Success Gate

> This gate defines the objective criteria that must be met before `resolverEnabled` is set to `true`  
> as the default in any production environment. No subjective judgment. Every criterion is measurable  
> from the telemetry the platform already collects.

---

## Gate Criteria

Gates are grouped by milestone. Each group must be fully satisfied before advancing.

### M4 Gates — Operational Qualification (Shadow Mode + Canary)

All criteria must be met simultaneously over a minimum evaluation window of **7 consecutive days** of  
production-like Shadow Mode traffic, then re-verified over **3 days** of Canary traffic.

| # | Criterion | Threshold | Measured From | Stage |
|---|---|---|---|---|
| G1 | Resolver success rate | ≥ 99.0% | `health.successRate` in `ResolutionMetrics` | Shadow + Canary |
| G2 | Healing rate (T3/T4 invocations) | ≤ 2.0% | `health.healingRate` | Shadow + Canary |
| G3 | Ambiguity rate | ≤ 1.0% | `ambiguity.ambiguityRate` | Shadow + Canary |
| G4 | p90 resolution latency | ≤ 200ms | `performance.p90Ms` | Shadow + Canary |
| G5 | p99 resolution latency | ≤ 500ms | `performance.p99Ms` | Shadow + Canary |
| G6 | Zero critical telemetry failures | 0 failures reaching test runner | `NDJSONSink` error log | Shadow |
| G7 | No regression vs legacy execution | Resolver success rate ≥ legacy success rate | Side-by-side Shadow comparison | Shadow |
| G8 | Minimum sample size | ≥ 10,000 resolution events | `AggregateStats.totalEvents` | Shadow |
| G9 | Failure rate | ≤ 1.0% | `health.failureRate` | Shadow + Canary |
| G10A | Explainability Completeness | 100/100 sampled decisions fully traceable | See G10A definition below | Shadow |

### M5 Gates — Replay Infrastructure

| # | Criterion | Threshold | Measured From | Stage |
|---|---|---|---|---|
| G10B | Explainability Reproducibility | 100% replay fidelity over Baseline Dataset | See G10B definition below | Post-Baseline |

### M6 Gates — Policy Evolution

| # | Criterion | Threshold | Measured From | Stage |
|---|---|---|---|---|
| G11 | Recommendation Precision | Tracked after humans begin reviewing | See G11 definition below | Post-PolicyChange |

---

## G10A — Explainability Completeness (Shadow Mode)

**Purpose:** Validate that the resolver emits a complete, traceable decision record for every execution.  
This validates the **runtime** — the Execution and Observability platforms — not the policy.

**Sampling:** Randomly sample 100 decisions from the live Shadow Mode telemetry stream.

**Evaluation:** For each sampled `ResolutionEvent`, verify all of the following:

| Check | Field / Source |
|---|---|
| Candidate list recorded | `providerContributions` non-null |
| Evidence trail recorded | `topScore`, `winnerSource` present |
| Decision explanation present | `decision` non-null, `decisionPolicyVersion` stamped |
| Resolution status recorded | `decision` is a valid `ResolutionDecision` variant |
| Recovery path (if used) recorded | `recoveryStrategy` non-null when `decision` starts with `RESOLVED_VIA_` |
| `ResolutionEvent` successfully persisted | Event appears in NDJSON file at expected path |
| Observation lineage reconstructable | Event survives `aggregate()` → `computeMetrics()` → `deriveObservations()` |
| Recommendation lineage reconstructable (if applicable) | At least one `Observation` traces to a `Recommendation` with matching `observationIds` |

**Pass threshold:** 100/100 checks pass across the 100 sampled decisions.

**What G10A answers:** "Can we explain every resolver decision made during execution?"

G10A must pass **before** the resolver controls any production execution (i.e., before Canary).

---

## G10B — Explainability Reproducibility (Replay)

**Purpose:** Validate that historical decisions can be reproduced from persisted telemetry alone.  
This validates the **Analytics + Intelligence platforms** — not the runtime.

**Sampling:** Use the frozen Baseline Dataset (collected during M4/M5).

**Pipeline:**

```
Baseline Dataset (frozen NDJSON)
        ↓
ResolutionAggregator
        ↓
MetricsEngine
        ↓
ObservationEngine
        ↓
RecommendationEngine
```

**Evaluation:** Run the pipeline twice on the same frozen dataset and verify:

| Check | Expectation |
|---|---|
| `AggregateStats` identical across runs | Deterministic aggregation |
| `ResolutionMetrics` identical across runs | Pure function invariant |
| `Observation[]` identical across runs (same ids, severities, values) | Provider determinism |
| `Recommendation[]` identical across runs (same ids, impacts, observationIds) | Traceability invariant |
| No `observationIds: []` in any `Recommendation` | Architecture Law 14 holds |
| Every `Observation` traceable to source `ResolutionMetrics` field | Lineage completeness |

**Pass threshold:** 100% fidelity — zero divergence across two replay runs.

**What G10B answers:** "Can we reproduce and audit historical intelligence conclusions from raw telemetry?"

G10B requires the **Baseline Dataset** to exist (M5 deliverable).

---

## G11 — Recommendation Precision (Policy Evolution)

**Purpose:** Measure the quality of the Intelligence Platform's recommendations over time.  
This becomes the primary KPI for the `RecommendationEngine` in production.

**When:** G11 tracking begins when humans start formally reviewing `Recommendation[]` outputs  
as part of the `PolicyChange` workflow (M6). It is not a binary pass/fail gate — it is an  
ongoing KPI.

**Tracking schema (per `Recommendation`):**

| Field | Values |
|---|---|
| `outcome` | `accepted` \| `rejected` \| `deferred` \| `false_positive` |
| `reviewedBy` | Engineer or team identifier |
| `reviewedAt` | Timestamp |
| `linkedPolicyChange` | `PolicyChange.id` if accepted |

**Derived KPIs:**

| KPI | Formula |
|---|---|
| Recommendation Precision | `accepted / (accepted + rejected + false_positive)` |
| Recommendation Acceptance Rate | `accepted / total reviewed` |
| Recommendation Override Rate | `rejected / total reviewed` |

**Baseline target (M6):** Precision ≥ 70% after first 50 reviewed recommendations.  
**Mature target:** Precision ≥ 85% after 200 reviewed recommendations.

**What G11 answers:** "Is the Intelligence Platform generating recommendations that humans actually act on?"

---

## Gate Evaluation Workflow

```
M4 — Shadow Mode (≥ 7 days)
  ↓  resolve G1–G9, G10A
  ↓  ALL PASS → Canary
  ↓  ANY FAIL → extend window or investigate

M4 — Canary (≥ 3 days, 10% of runs)
  ↓  re-verify G1, G4, G5, G9
  ↓  PASS → Default Rollout

M4 Default Rollout
  ↓  full gate re-evaluated after 30 days

M5 — Baseline Dataset collected (7–30 days post-Canary)
  ↓  freeze dataset
  ↓  run G10B replay

M5 PASS → M6 — Policy Evolution begins
  ↓  humans review Recommendations
  ↓  PolicyChange workflow active
  ↓  G11 tracking begins

Every future policy change → replay Baseline Dataset → compare before/after
```

---

## Per-Criterion Guidance

### G1 — Success Rate ≥ 99%

The resolver must match or exceed the element location reliability of raw `page.locator()`. At 99%, the resolver may be responsible for at most 1 additional failure per 100 steps compared to perfect execution. Below 99%, the resolver is introducing more risk than it removes.

**If failing**: Run `ProviderMetrics` to find which providers have low contribution frequency. Check `decisionCounts` for elevated `NEEDS_HEALING` or `AMBIGUOUS` volumes.

### G2 — Healing Rate ≤ 2%

High healing rate indicates that the primary candidate generation and scoring pipeline is frequently inadequate. Healing (T3 DOM similarity) is computationally expensive and indicates selector instability.

**If failing**: Inspect `pageKeyCounts` to identify which pages trigger healing. These pages likely have unstable DOM patterns. Run shadow DOM or dynamic ID analysis for those pages.

### G3 — Ambiguity Rate ≤ 1%

Ambiguous decisions mean the scorer cannot distinguish between two candidates. Repeated ambiguity at the same `pageKey` indicates a scoring weight problem.

**If failing**: Check `ProviderMetrics` — if one provider dominates and another never contributes, the score spread is too narrow. Consider adjusting `ScorePolicy` weights via PolicyChange.

### G4 & G5 — Latency Targets

The resolver must not make tests meaningfully slower. At p90 ≤ 200ms and p99 ≤ 500ms, the resolver adds at most a few seconds to a typical 100-step test suite.

**If failing**: Check `stageDurationSamples['total']` for outlier patterns. High p99 with acceptable p90 suggests `PipelineRetryStrategy` is firing on a small subset of steps (the 600ms wait dominates).

### G6 — Zero Telemetry Failures Reaching Test Runner

A telemetry write failure should be silent. If any telemetry error is surfacing as a test failure or warning visible to the test runner, the isolation invariant is broken.

**If failing**: Check `NDJSONSink` error handling — the try/catch must swallow all errors without re-throwing.

### G7 — No Regression vs Legacy

Run both paths in parallel (shadow mode) for at least 24 hours before the evaluation window. The resolver success rate must not be lower than the legacy rate over the same steps.

### G8 — Minimum 10,000 Events

Statistical thresholds at G1–G5 are not meaningful below this sample size. A 99% success rate over 50 events is not evidence of production readiness.

### G9 — Failure Rate ≤ 1%

`FAILED_*` outcomes mean the resolver and all recovery strategies were exhausted. These steps would have caused test failures. More than 1% failure rate is unacceptable for production.

### G10A — Explainability Completeness

See full definition above. Must be evaluated from live Shadow Mode telemetry before Canary begins.

### G10B — Explainability Reproducibility

See full definition above. Requires the M5 Baseline Dataset. Validates the Analytics + Intelligence pipeline, not the runtime.

### G11 — Recommendation Precision

See full definition above. Ongoing KPI, not a binary gate. Begins tracking in M6 when humans review PolicyChange candidates.

---

## Gate Failure Protocol

If the gate fails, do NOT disable telemetry or lower the thresholds to pass. Instead:

1. Identify which criteria failed and by how much
2. Run the full Intelligence Pipeline (Metrics → Observations → Recommendations)
3. Review Recommendations — create PolicyChange records for actionable ones
4. Re-run the evaluation window on updated policy
5. If the same criterion fails twice across two policy versions, escalate to architecture review

---

## Rollout Stages

| Stage | Configuration | Duration | Gates |
|---|---|---|---|
| Shadow | Legacy is authoritative; resolver runs in predict-only mode | ≥ 7 days | G1–G9, G10A |
| Canary | `resolverEnabled: true` for 10% of test runs | ≥ 3 days | G1, G4, G5, G9 re-verified |
| Default | `resolverEnabled: true` for all runs | — | Full gate re-evaluated after 30 days |
| Replay Gate | M5 Baseline Dataset frozen and replayed | Once | G10B |
| Policy KPI | M6 PolicyChange workflow active | Ongoing | G11 (tracked, not binary) |

---

## Post-Rollout Monitoring

After `resolverEnabled` becomes default, run the Intelligence Pipeline weekly:

```
aggregate({ timeWindow: { start: lastWeek, end: now } })
→ computeMetrics()
→ deriveObservations()
→ deriveRecommendations()
```

Any `Observation` with severity `'critical'` must be reviewed within 48 hours.  
Any `Recommendation` with impact `'high'` must be reviewed before the next sprint.
