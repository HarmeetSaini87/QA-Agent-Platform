# Element Resolution Platform — Schema Compatibility Matrix

> **Status**: v1.0 Frozen  
> **Last updated**: Phase 5C  
> Every schema is independently versioned. Bumping one schema version does not require bumping others.

---

## Schema Version Registry

| Schema | Constant | Current Version | File |
|---|---|---|---|
| Signal Schema | *(implicit)* | 1 | `recorder-extension/content_script.js` |
| Locator Schema | *(implicit)* | 1 | `src/utils/recorderParser.ts` |
| Event Schema | `EVENT_SCHEMA_VERSION` | 1 | `src/data/types.ts` |
| Metrics Schema | `METRICS_SCHEMA_VERSION` | 1 | `src/data/types.ts` |
| Observation Schema | `OBSERVATION_SCHEMA_VERSION` | 1 | `src/data/types.ts` |
| Recommendation Schema | `RECOMMENDATION_SCHEMA_VERSION` | 1 | `src/data/types.ts` |

---

## Compatibility Table

| Artifact | Schema Version | Compatible Recorder | Compatible Telemetry | Compatible Analytics | Compatible Intelligence |
|---|---|---|---|---|---|
| `SignalMap` | 1 | ≥ 1.0 | — | — | — |
| `Locator` | 1 | ≥ 1.0 | — | — | — |
| `ResolutionEvent` | 1 | — | ≥ 1.0 | ≥ 1.0 | ≥ 1.0 |
| `AggregateStats` | 1 | — | — | ≥ 1.0 | ≥ 1.0 |
| `ResolutionMetrics` | 1 | — | — | ≥ 1.0 | ≥ 1.0 |
| `Observation` | 1 | — | — | — | ≥ 1.0 |
| `Recommendation` | 1 | — | — | — | ≥ 1.0 |
| `PolicyChange` | 1 | — | — | — | ≥ 6.0 (Phase 6) |

---

## When to Bump a Schema Version

### `EVENT_SCHEMA_VERSION`
Bump when **any field is added, removed, renamed, or its type changes** in `ResolutionEvent`.

Do NOT bump for:
- Changes to `ResolutionTelemetry` (different bounded context)
- Adding new recovery strategies or candidate providers
- Policy threshold changes

Example migration: a new `RecoveryEvent` adding `recoveryDurationMs` requires `EVENT_SCHEMA_VERSION = 2`.

### `METRICS_SCHEMA_VERSION`
Bump when **any field is added or removed** in `AggregateStats` or `ResolutionMetrics`.

Do NOT bump for:
- New `ObservationProvider` or `ScoringProvider` (no schema change)
- Threshold changes in existing metrics computations

### `OBSERVATION_SCHEMA_VERSION`
Bump when **the `Observation` interface shape changes**.

Do NOT bump for:
- Adding a new `ObservationProvider` (the schema is unchanged)
- Changing observation thresholds or severity mappings

### `RECOMMENDATION_SCHEMA_VERSION`
Bump when **the `Recommendation` interface shape changes**.

Do NOT bump for:
- Adding a new `RecommendationProvider`
- Changing recommendation text or impact classifications

---

## Backward Compatibility Policy

### Breaking changes (require schema version bump + migration)
- Removing a field from any schema type
- Renaming a field
- Changing a field's type in an incompatible way

### Non-breaking changes (no schema bump required)
- Adding an optional field (existing consumers ignore unknown fields when parsing NDJSON)
- Adding a new provider to a registry
- Changing default threshold values in a policy

### Consumption rule
When reading NDJSON files, always check `eventSchemaVersion` (or `metricsSchemaVersion`, etc.) before deserializing. If the version is higher than what the current consumer understands, log a warning and skip — do not crash.

---

## Resolver Version vs Schema Versions

These are independent. The resolver version (`RESOLVER_VERSION = '1.0.0'`) identifies the execution logic version. Schema versions identify the data contract version. A resolver update that improves candidate generation but does not change `ResolutionEvent`'s shape should bump the resolver version only.

| Change | Bump resolver version | Bump event schema | Bump metrics schema |
|---|---|---|---|
| New candidate provider | ✓ | — | — |
| New evidence field in ResolutionEvent | ✓ | ✓ | — |
| New metric in ResolutionMetrics | — | — | ✓ |
| Decision threshold change | ✓ | — | — |
| Bug fix in scoring | ✓ | — | — |
