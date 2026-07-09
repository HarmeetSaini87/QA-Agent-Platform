# Element Resolution Platform — Production Success Gate

> This gate defines the objective criteria that must be met before `resolverEnabled` is set to `true`  
> as the default in any production environment. No subjective judgment. Every criterion is measurable  
> from the telemetry the platform already collects.

---

## Gate Criteria

All criteria must be met simultaneously over a minimum evaluation window of **7 consecutive days** of production-like traffic.

| # | Criterion | Threshold | Measured From |
|---|---|---|---|
| G1 | Resolver success rate | ≥ 99.0% | `health.successRate` in `ResolutionMetrics` |
| G2 | Healing rate (T3/T4 invocations) | ≤ 2.0% | `health.healingRate` |
| G3 | Ambiguity rate | ≤ 1.0% | `ambiguity.ambiguityRate` |
| G4 | p90 resolution latency | ≤ 200ms | `performance.p90Ms` |
| G5 | p99 resolution latency | ≤ 500ms | `performance.p99Ms` |
| G6 | Zero critical telemetry failures | 0 failures reaching test runner | `NDJSONSink` error log |
| G7 | No regression vs legacy execution | Legacy success rate ≤ Resolver success rate | Compare with `featureFlags.resolverEnabled = false` run |
| G8 | Minimum sample size | ≥ 10,000 resolution events | `AggregateStats.totalEvents` |
| G9 | Failure rate | ≤ 1.0% | `health.failureRate` |

---

## Gate Evaluation Workflow

```
1. Enable resolver on shadow traffic (duplicate execution — both paths run, legacy is authoritative)
       ↓
2. Collect telemetry for 7 days
       ↓
3. Run ResolutionAggregator + MetricsEngine over the window
       ↓
4. Check all 9 criteria
       ↓
   ALL PASS → proceed to Step 5
   ANY FAIL → extend evaluation window or investigate failure; do not proceed
       ↓
5. Run ObservationEngine → RecommendationEngine
       ↓
6. Human reviews Recommendations — apply any critical policy changes via PolicyChange workflow
       ↓
7. Re-evaluate criteria on updated policy (repeat from Step 2 if policy changed)
       ↓
8. Set resolverEnabled = true as default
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

| Stage | Configuration | Duration | Gate |
|---|---|---|---|
| Shadow | `resolverEnabled: false` (authoritative) + resolver runs in parallel | ≥ 7 days | All 9 criteria pass |
| Canary | `resolverEnabled: true` for 10% of test runs | ≥ 3 days | G1, G4, G5, G9 re-verified |
| Default | `resolverEnabled: true` for all runs | — | Full gate re-evaluated after 30 days |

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
