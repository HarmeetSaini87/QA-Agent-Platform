# ADR-005 — Policy Governance and the PolicyChange Artifact

**Status**: Accepted  
**Date**: 2026-07-09  
**Deciders**: Platform architecture review  
**Applies to**: Phase 6 (Policy Evolution) + all policy-bearing components

---

## Context

The platform makes resolution decisions through externalized policies (`DecisionPolicy`, `ScorePolicy`). As telemetry accumulates, the Intelligence Platform produces `Recommendation[]` — suggestions to adjust these policies. Without governance, policy changes are:
- Applied directly to code without audit trail
- Impossible to correlate with downstream metric changes
- Irreversible without git history inspection

The platform needed a governance mechanism that:
- Records every policy change with full context (what changed, why, who approved)
- Links changes to the recommendations that motivated them
- Makes the impact of each change measurable via telemetry comparison
- Never applies a recommendation automatically

---

## Decision

A `PolicyChange` artifact is introduced as the governance record for every policy evolution:

```typescript
interface PolicyChange {
  id:                       string;   // UUID
  createdAt:                number;   // epoch ms
  approvedBy:               string;   // human identifier
  approvedAt:               number;   // epoch ms
  rationale:                string;   // human-written justification

  // Traceability
  basedOnRecommendationIds: string[];              // which Recommendations motivated this
  basedOnObservationIds:    string[];              // which Observations were cited

  // What changed
  oldDecisionPolicyVersion: string;
  newDecisionPolicyVersion: string;
  oldScorePolicyVersion:    string;
  newScorePolicyVersion:    string;
  oldPolicySnapshot:        Partial<ResolutionPolicy>;
  newPolicySnapshot:        Partial<ResolutionPolicy>;
}
```

**Governance chain**:
```
Recommendation[]
      ↓
Human review (no automatic step)
      ↓
PolicyChange (created manually or via future UI)
      ↓
Policy Registry (new versioned policy stored)
      ↓
ResolutionCoordinator (uses new policy on next run)
      ↓
Telemetry (events carry new policyVersion)
      ↓
MetricsEngine (can compare before/after by policyVersion filter)
```

`PolicyChange` records are persisted to `data/policy-changes/` as append-only NDJSON, following the same pattern as telemetry events.

---

## What PolicyChange Enables

**Before/after comparison**: Filter `AggregateOptions.filters.decisionPolicyVersion` to compare metrics across two policy versions. The `PolicyChange` record provides the join key.

**Audit trail**: Every policy in production can be traced to: which recommendation motivated it, which observations supported the recommendation, which metrics produced the observations, which events produced the metrics.

**Rollback awareness**: If `newDecisionPolicyVersion` metrics are worse than `oldDecisionPolicyVersion`, the `PolicyChange` record documents exactly what changed, enabling safe rollback.

---

## What is NOT Permitted

- `RecommendationEngine` may not create `PolicyChange` records.
- `ObservationEngine` may not create `PolicyChange` records.
- No component in the Intelligence Platform may modify `ResolutionPolicy` at runtime.
- No automatic policy application, regardless of observation confidence or recommendation severity.

This is a hard constraint, not a convention. Phase 6 may introduce a Policy Proposal workflow, but the human approval gate is permanent.

---

## Alternatives Considered

**No artifact, just git commits**: Rejected. Git history is a code change log, not a policy governance log. Policy changes that don't touch code (e.g., changing threshold values at runtime) would have no record. Cross-referencing git commits with telemetry time windows is operationally fragile.

**Policy versioning via semver in code**: Considered for `DefaultDecisionPolicy@1` naming. Retained for policy version strings, but insufficient alone — the string records the version, not the change event, not the recommendation that motivated it, and not who approved it.

**Automatic policy application above a confidence threshold**: Rejected. Recommendations are opinions derived from limited telemetry windows. An automated system applying policy changes based on a single week's data could regress a working configuration. The human gate is not bureaucracy — it is the safety margin between the Intelligence Platform and the Execution Platform.

---

## Consequences

**Positive**:
- Every production policy has a `PolicyChange` record linking it to observations and recommendations.
- Before/after metric comparison is straightforward using policy version filters.
- The governance chain is explicit, not implicit.

**Negative**:
- Adds a manual step to policy evolution. Policy changes cannot happen without a human creating a `PolicyChange` record.
- `PolicyChange` persistence is a new I/O concern separate from telemetry persistence.

**Constraints**:
- `PolicyChange.basedOnRecommendationIds` must reference valid `Recommendation.id` values.
- `PolicyChange.basedOnObservationIds` must reference valid `Observation.id` values.
- Policy version strings in `PolicyChange` must match the version strings stamped on `ResolutionEvent` records for the before/after comparison to be queryable.
