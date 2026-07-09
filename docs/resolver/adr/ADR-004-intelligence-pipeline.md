# ADR-004 — Intelligence Pipeline: Aggregate → Metrics → Observe → Recommend

**Status**: Accepted  
**Date**: 2026-07-09  
**Deciders**: Platform architecture review  
**Applies to**: Analytics Platform (Phase 5B) + Intelligence Platform (Phase 5C)

---

## Context

After accumulating `ResolutionEvent` records, the platform needed a way to derive actionable intelligence from them. The naive approach — read events, compute some statistics, emit recommendations — collapses several bounded concerns into one component and makes each impossible to evolve, test, or understand independently.

The platform needed:
- Facts separated from opinions (an observation should never suggest an action)
- Recommendations traceable to the observations that produced them
- Each stage independently testable with no filesystem, network, or runtime dependencies
- A single I/O boundary so the majority of the intelligence pipeline is pure

---

## Decision

A four-stage one-way pipeline:

```
ResolutionEvent (NDJSON)
       ↓
ResolutionAggregator     ← ONLY stage that reads files
       ↓
AggregateStats           ← lossless OLAP cube (no pre-computation)
       ↓
MetricsEngine            ← pure: derives rates, percentiles, counts
       ↓
ResolutionMetrics        ← fully provenanced (metadata: window, filters, computedAt)
       ↓
OBSERVATION_PROVIDERS[]  ← pure registry: states facts
       ↓
Observation[]            ← facts only, with severity and sampleSize
       ↓
RECOMMENDATION_PROVIDERS[] ← pure registry: states opinions
       ↓
Recommendation[]         ← opinions only, citing ≥1 observationId each
```

**Lossless aggregation**: `AggregateStats` stores raw arrays and counts — not pre-computed rates. This allows `MetricsEngine` to compute any statistic from a single aggregation pass. If a new metric is needed, the aggregator does not need to change.

**Provenance**: `ResolutionMetrics.metadata` records `sourceEvents`, `aggregationWindow`, and `filters` used to produce the snapshot. Every metrics snapshot is reproducible and auditable.

**Traceability**: Every `Recommendation` references at least one `Observation` via `observationIds`. `RecommendationEngine` drops recommendations with empty `observationIds` at runtime.

---

## Alternatives Considered

**Collapse Metrics + Observations**: Rejected. An `ObservationEngine` that reads `AggregateStats` directly would need to re-implement metric computations internally, or it would be coupled to the raw aggregation format. When `AggregateStats` evolves, every observation provider that reads it directly would break.

**Collapse Observations + Recommendations**: Rejected. This produces "smart observations" that contain embedded suggestions. The distinction matters for future Phase 6 governance: the human approval gate needs to consume `Recommendation[]`, not re-parse mixed-purpose observation strings.

**Direct file-to-recommendation pipeline**: Rejected. No intermediate types means no independent testability. The entire pipeline would need integration test fixtures to verify any component. Individual pure functions can be verified with unit tests against typed inputs.

---

## Consequences

**Positive**:
- `ResolutionAggregator` can be replaced (e.g., streaming parser for very large datasets) without touching `MetricsEngine` or anything downstream.
- `MetricsEngine`, `ObservationEngine`, and `RecommendationEngine` are pure functions testable with plain TypeScript — no filesystem, no Playwright, no browser.
- New observation domains (e.g., `FrameworkObservationProvider`) can be added to `OBSERVATION_PROVIDERS` without modifying the engine.
- Phase 6 (Policy Evolution) consumes `Recommendation[]` — a stable, versioned contract — not raw metrics.

**Negative**:
- Four types (`AggregateStats`, `ResolutionMetrics`, `Observation[]`, `Recommendation[]`) rather than one. Each must be maintained and versioned.
- The lossless aggregation design (`stageDurationSamples` as raw arrays) uses more memory than pre-computed averages. For 1M+ events this requires streaming aggregation rather than in-memory accumulation — a future `ResolutionAggregator` concern, not a current one.

**Constraints**:
- `MetricsEngine`, `observationEngine.ts`, `recommendationEngine.ts` must never import `fs` or any Node.js I/O module.
- `RecommendationEngine` must consume `Observation[]` only — never `ResolutionMetrics` directly.
- Every `Recommendation` must cite at least one `Observation` via `observationIds`. This is enforced at runtime.
