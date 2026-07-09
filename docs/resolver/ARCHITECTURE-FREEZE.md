# Architecture Freeze — Platform v1.0

**Status:** FROZEN  
**Effective:** Commit `b52dead`  
**Platform version:** 1.0  

---

## Declaration

Platform v1.0 architecture is frozen as of `b52dead`.

From this commit forward, **telemetry is the primary artifact**, not code.

Every future engineering decision must be traceable to one of:

- `ResolutionEvent[]` — raw operational record
- `AggregateStats` — lossless aggregation
- `ResolutionMetrics` — derived measurements
- `Observation[]` — stated facts about the platform
- `Recommendation[]` — opinions backed by observations

A proposal without a telemetry citation is not actionable.

---

## What the freeze means

### Allowed

| Change | Approval required |
|---|---|
| Bug fixes to existing pipeline stages | P0 — Engineering review |
| Performance improvements (no behavior change) | P0 — Engineering review |
| New provider implementations (ARIA, Image, etc.) | P0 — Engineering review |
| Documentation and governance updates | P0 — Engineering review |
| Threshold / weight adjustments to existing policies | P1 — Policy review with telemetry evidence |

### Not allowed without formal review

| Change | Why blocked |
|---|---|
| New pipeline stages | Breaks phase purity contract |
| New `ResolverMode` values beyond Legacy/Shadow/Resolver | Platform modes are a contract, not a feature list |
| Cross-layer coupling (e.g. Intelligence Platform reading Playwright types) | Violates bounded-context invariants |
| Runtime heuristics without telemetry evidence | Architecture was built to eliminate these |
| Schema-breaking changes without version increment | Breaks replay and baseline comparison |
| `AggregateStats` or `ResolutionEvent` field removal | Breaks backward compatibility of persisted events |

---

## Change Classification (P0 / P1 / P2)

### P0 — Operational

Examples: provider implementations, bug fixes, documentation, performance improvements.

**Process:** Engineering review. No telemetry citation required.  
**ADR required:** No.

### P1 — Policy

Examples: changing `winnerThreshold`, adjusting score weights, modifying recovery strategy priority.

**Process:** Policy review. Must cite `ResolutionMetrics` or `Observation[]` evidence.  
Must create a `PolicyChange` record (see `docs/resolver/adr/ADR-005`).  
**ADR required:** No (PolicyChange record is sufficient).

### P2 — Architecture

Examples: new pipeline stage, new schema field, new subsystem, new `ResolverMode`.

**Process:** Architecture review. Must include:
- Justification from operational telemetry (G1–G9 data or Observation evidence)
- ADR in `docs/resolver/adr/`
- Backward compatibility analysis against `COMPATIBILITY-MATRIX.md`
- Update to `ARCHITECTURE.md`

**ADR required:** Yes. No P2 change merges without a committed ADR.

---

## Operational Qualification Discipline

While Shadow Mode telemetry accumulates (M4 Stage 2):

1. **Do not make policy changes** during the first observation window, even if an interesting signal appears on Day 2. Wait for the full window. Evaluate trends, not snapshots.

2. **Do not tune providers** based on early Prediction Agreement numbers. The disagreement rate needs context — compare it to the Top-10 Disagreement report after the full window.

3. **Watch these five signals first**, in this order:
   - Prediction Agreement (disagreements are learning opportunities, not failures)
   - Top-10 Disagreements (highest-value operational report)
   - Ambiguity Rate (validates scoring policy discriminability)
   - Recovery Demand (AMBIGUOUS / NEEDS_HEALING counts predict Canary behavior)
   - Provider Distribution (identifies dead providers before policy tuning begins)

4. **Do not file a PolicyChange** until G1–G9 and G10A are all evaluated at end of window.

---

## What changed at b52dead

| Before b52dead | After b52dead |
|---|---|
| Primary artifact: code | Primary artifact: telemetry |
| Primary question: "How should the platform work?" | Primary question: "How does the platform actually behave?" |
| Success measured by: new capabilities | Success measured by: qualification stability and policy precision |
| Architecture: evolving | Architecture: frozen |

---

## Review history

| Commit | Change type | Description |
|---|---|---|
| `352681b` | — | Platform v1.0 Engineering Complete |
| `735fdcb` | — | Platform Governance Complete (G10A/G10B/G11, ROADMAP) |
| `ed28abf` | — | Shadow Mode Architecture Complete |
| `b52dead` | — | M4 Stage 1 Complete. Architecture freeze begins. |

All future entries in this table must be classified P0 / P1 / P2.
