# Element Resolution Platform — Versioning Guide

> This guide defines how to evolve the platform without breaking existing contracts.  
> Read before making any change to a public interface, schema type, or policy constant.

---

## The Three Independent Version Axes

```
Resolver Version        — execution logic version (semver)
    e.g. '1.0.0' → '1.1.0'

Schema Versions         — data contract versions (integer)
    eventSchemaVersion: 1 → 2
    metricsSchemaVersion: 1 → 2
    ...

Policy Versions         — named policy snapshots (string)
    'DefaultDecisionPolicy@1' → 'DefaultDecisionPolicy@2'
```

These never share a version counter. Bumping one does not require bumping the others.

---

## Resolver Version (`RESOLVER_VERSION`)

Located in: `src/utils/persistingTelemetryEmitter.ts`

Follows semantic versioning: `MAJOR.MINOR.PATCH`

| Change type | Version bump |
|---|---|
| Bug fix in existing provider logic | PATCH |
| New provider added to a registry | MINOR |
| Provider removed or behaviour changed significantly | MAJOR |
| Phase completed (e.g., Phase 4 → Phase 5) | MINOR |
| Architecture Stabilization Review | MAJOR |

Every `ResolutionEvent` carries `resolverVersion`. This allows metrics to be filtered by resolver version to compare the same policy across different execution implementations.

---

## Event Schema Version (`EVENT_SCHEMA_VERSION`)

Located in: `src/data/types.ts`, stamped in `persistingTelemetryEmitter.ts`

Integer. Increment by 1 for every breaking change to `ResolutionEvent`.

**Requires bump**:
- Removing a field from `ResolutionEvent`
- Renaming a field
- Changing a field type (e.g., `string | null` → `string`)
- Redefining what a field means (e.g., `decision` changes from `'RESOLVED'` to `'resolved'`)

**Does not require bump**:
- Adding an optional field (existing parsers skip unknown fields)
- Adding a new provider (doesn't change the event shape)
- Changing policy thresholds

**How to migrate**: When bumping `EVENT_SCHEMA_VERSION`:
1. Update `ResolutionEvent` in `types.ts`
2. Update `_transform()` in `persistingTelemetryEmitter.ts`
3. Update `COMPATIBILITY-MATRIX.md`
4. Write a migration note in the ADR or CHANGELOG
5. Update `ResolutionAggregator._parseNdjsonFile()` to handle both old and new versions if backward compatibility is needed

---

## Metrics Schema Version (`METRICS_SCHEMA_VERSION`)

Located in: `src/data/types.ts`, stamped in `metricsEngine.ts` output

Integer. Increment when `AggregateStats` or `ResolutionMetrics` shape changes.

Every `ResolutionMetrics` snapshot carries `metricsSchemaVersion` and `derivedFromEventSchemaVersion`. The combination makes every snapshot fully auditable:

```
metricsSchemaVersion = 1          ← which metrics contract was used
derivedFromEventSchemaVersion = 1 ← which events were the source
```

If events are re-aggregated after an `EVENT_SCHEMA_VERSION` bump, the new `ResolutionMetrics` will carry the new `derivedFromEventSchemaVersion`, distinguishing it from previously-computed snapshots over the same time window.

---

## Observation & Recommendation Schema Versions

Same rules as Metrics Schema Version, applied to `Observation` and `Recommendation` interfaces respectively.

Every `Observation` and `Recommendation` carries its `schemaVersion` field for the same reason.

---

## Policy Version Strings

Located in: `src/utils/persistingTelemetryEmitter.ts`

Format: `'<PolicyName>@<integer>'`

Examples:
- `'DefaultDecisionPolicy@1'` → `'DefaultDecisionPolicy@2'`
- `'ConservativeDecisionPolicy@1'`

Policy version strings are stamped on every `ResolutionEvent`, enabling:
- Metric comparison before/after a policy change
- `PolicyChange` records to reference exact policy versions

**When to bump**: Any change to the default threshold values in `DefaultDecisionPolicy` or `DefaultScorePolicy` requires a new policy version string. The version string must be updated in `persistingTelemetryEmitter.ts` to take effect on new runs.

**Named policies**: If a team deploys a non-default policy (e.g., a stricter `winnerThreshold` for a specific project), that policy should have its own named version string injected at `ResolutionCoordinator` construction time. Do not modify the `DEFAULT_*` constants for project-specific tuning.

---

## Adding a New Provider (No Version Bump Required)

Adding to any provider registry does not change any schema. The steps are:

1. Implement the provider interface (see extension checklist in `EXTENSION-CHECKLIST.md`)
2. Add to the relevant registry array
3. Write unit tests
4. Update `ARCHITECTURE.md` File Index if the provider is in a new file
5. No schema version bump required

The resolver version may bump (MINOR) if the new provider meaningfully changes resolution behaviour.

---

## PolicyChange Versioning

`PolicyChange` records link `oldDecisionPolicyVersion` and `newDecisionPolicyVersion` strings to the telemetry that was generated under each. This is how before/after impact measurement works:

```typescript
// Measure impact of policy change PC-001
const before = await aggregate({ filters: { decisionPolicyVersion: 'DefaultDecisionPolicy@1' } });
const after  = await aggregate({ filters: { decisionPolicyVersion: 'DefaultDecisionPolicy@2' } });

const beforeMetrics = computeMetrics(before);
const afterMetrics  = computeMetrics(after);
// Compare: afterMetrics.health.successRate vs beforeMetrics.health.successRate
```

`PolicyChange` records are stored in `data/policy-changes/` as NDJSON, never modified after creation.
