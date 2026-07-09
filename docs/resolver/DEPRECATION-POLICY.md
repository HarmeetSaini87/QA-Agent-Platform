# Element Resolution Platform — Deprecation Policy

> This policy governs how schemas, interfaces, provider contracts, and policy versions  
> are deprecated and eventually removed. Read before proposing any breaking change.

---

## Principles

1. **Telemetry data outlives code**. NDJSON files persist indefinitely. A schema version bump in code does not invalidate existing files. Readers must always handle the previous schema version.
2. **Deprecation is not deletion**. A deprecated contract continues to work until the removal window closes.
3. **Breaking changes require evidence**. A schema field is not removed because it looks unused — it is removed only after the removal is justified by telemetry or explicit migration.
4. **Mixed-version environments are normal**. During any deprecation window, files written by v1 and v2 coexist. Every reader must handle both.

---

## Deprecation Lifecycle

```
Announcement → Deprecation Window → Migration → Removal
```

| Stage | Duration | Action required |
|---|---|---|
| **Announcement** | Day 0 | ADR updated with deprecation rationale; field/interface marked `@deprecated` in TypeScript |
| **Deprecation Window** | Minimum 90 days | Old contract still works; new contract available; warnings emitted on use of old path |
| **Migration** | Within window | All callers updated; golden test fixtures regenerated |
| **Removal** | After window closes | Old contract removed; schema version bumped |

90 days is the minimum. For schemas that appear in persisted NDJSON files (`ResolutionEvent`, `AggregateStats`), the window extends to 180 days unless all historical files have been migrated.

---

## Per-Artifact Deprecation Rules

### Signal Schema (`SignalMap`, `SignalEntry`)

These types are written to `locators.json` during recording. They persist indefinitely.

- A field removal requires a **180-day deprecation window**.
- `recorderParser.ts` must handle both old and new field presence throughout the window.
- After removal, existing recordings with the old field are still valid — unknown fields are ignored.

### `ResolutionEvent` (`EVENT_SCHEMA_VERSION`)

Written to NDJSON files that may span years.

- **Never remove a field within the same schema version.**
- To remove a field: bump `EVENT_SCHEMA_VERSION`, update `_parseNdjsonFile()` in `ResolutionAggregator` to handle both versions, maintain the old read path for 180 days.
- Readers must check `eventSchemaVersion` before deserializing. Unknown version → log warning, skip event (never crash).

```typescript
// Correct mixed-version reading pattern
if (event.eventSchemaVersion === 1) {
  // ... parse v1 shape
} else if (event.eventSchemaVersion === 2) {
  // ... parse v2 shape
} else {
  console.warn(`Unknown event schema version: ${event.eventSchemaVersion} — skipping`);
}
```

### `AggregateStats` / `ResolutionMetrics` (`METRICS_SCHEMA_VERSION`)

These are computed on-demand from events — they are not persisted by default. Deprecation window is **30 days** (shorter because callers are in-process, not file-based).

- Exception: if `AggregateStats` or `ResolutionMetrics` snapshots are being persisted by a consumer, apply the 90-day window.

### `Observation` / `Recommendation` (`OBSERVATION_SCHEMA_VERSION`, `RECOMMENDATION_SCHEMA_VERSION`)

Produced on-demand. Deprecation window is **30 days**.

- `Observation.id` is used as a foreign key in `Recommendation.observationIds` and `PolicyChange.basedOnObservationIds`. Never change the ID format without updating all references.

### `PolicyChange`

`PolicyChange` records are immutable after creation. **Fields may never be removed.** New optional fields may be added without a version bump.

### Provider Contracts (`ObservationProvider`, `RecommendationProvider`, etc.)

Provider interfaces are extended, never contracted. New optional methods may be added. Removing a method from a provider interface requires:
1. All registered providers updated to not use the method
2. 90-day notice to any external providers registered outside the platform

---

## Breaking Change Classification

| Change | Classification | Window |
|---|---|---|
| Remove field from `ResolutionEvent` | Breaking | 180 days |
| Remove field from `AggregateStats` | Breaking | 90 days |
| Remove field from `Observation` or `Recommendation` | Breaking | 30 days |
| Remove method from provider interface | Breaking | 90 days |
| Rename a field in any schema | Breaking | Same as removal |
| Change a field's type incompatibly | Breaking | Same as removal |
| Add optional field to any schema | Non-breaking | None |
| Add new provider to a registry | Non-breaking | None |
| Change default policy threshold | Non-breaking (behavior change) | Announce in PolicyChange |
| Change observation severity thresholds | Non-breaking (behavior change) | Document in CHANGELOG |

---

## Mixed-Version Environment Behavior

During a deprecation window, NDJSON files may contain events with multiple schema versions.

`ResolutionAggregator` must:
- Read and parse all versions within the supported window
- Emit a `warning` (not `error`) for unrecognized versions
- Never crash on a single event parse failure (existing isolation guarantee)
- Never silently drop events from a recognized version

`MetricsEngine` receives `AggregateStats` — it sees aggregated numbers, not raw events. It is version-agnostic as long as `AggregateStats` is correctly populated by the aggregator.

---

## Announcing a Deprecation

Every deprecation requires:

1. **TypeScript annotation**: Add `/** @deprecated Use X instead. Removal: YYYY-MM-DD. */` on the field or interface.
2. **ADR update**: Add a `## Deprecation` section to the relevant ADR, or create a new ADR if the deprecation reflects a significant architectural change.
3. **COMPATIBILITY-MATRIX.md update**: Add the deprecation timeline to the affected schema row.
4. **CHANGELOG entry**: Record the deprecation date and planned removal date.

No deprecation is valid without all four steps completed.

---

## Removal Checklist

Before removing a deprecated field or interface:

- [ ] Deprecation window has elapsed
- [ ] All callers in this repository updated
- [ ] Golden test fixtures regenerated
- [ ] Schema version bumped
- [ ] `COMPATIBILITY-MATRIX.md` updated to reflect new version
- [ ] `VERSIONING-GUIDE.md` updated if bump rules changed
- [ ] ADR updated with removal date
- [ ] `ResolutionAggregator` v-dispatch updated to handle old schema version as legacy read-only path (for persisted event files)
