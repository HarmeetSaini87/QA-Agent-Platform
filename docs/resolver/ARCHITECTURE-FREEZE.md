# Architecture Freeze — Platform v1.0

**Status:** FROZEN  
**Effective:** Commit `b52dead`  
**Platform version:** 1.0  
**Agent role:** Validation Engineer (not Architect / Developer)

---

## Phase Status

| Phase | Activity | Status |
|---|---|---|
| Phase 1 | Design the platform | ✅ Complete |
| Phase 2 | Implement the platform | ✅ Complete |
| Phase 3 | Prove the platform | 🚧 Current |

Core platform development is complete. There is no missing subsystem.  
What remains is **validation**, not development.

---

## Agent Role After b52dead

The agent's role has shifted from architect/developer to **validation engineer**.

**Before b52dead:** "What subsystem should we build next?"  
**After b52dead:** "What does the telemetry actually tell us?"

### What the agent does now

| Task | Trigger |
|---|---|
| Analyze Qualification Report | After Shadow Mode window closes |
| Compare telemetry between frameworks | After ≥7 days of shadow events |
| Identify Top-10 disagreement patterns | Ongoing during M4 Stage 2 |
| Explain why a provider contributes poorly | When `ProviderMetrics` shows < 5% frequency |
| Recommend whether a new provider is justified | When telemetry identifies a real gap |
| Review a proposed PolicyChange | P1 change request |
| Validate Success Gate G1–G11 | At end of each evaluation window |

### What the agent does NOT do unprompted

- Invent new pipeline stages
- Propose new subsystems
- Add new `ResolverMode` values
- Design Phase 6 or beyond

Phase 6 does not begin until Shadow Mode, Qualification Report, Baseline Dataset,  
and Replay Dataset are complete. Otherwise it optimizes assumptions, not evidence.

### When development resumes

Only when telemetry produces evidence. Examples:

| Telemetry signal | Development response |
|---|---|
| Prediction Agreement ≥ 99% | No action needed |
| PrimeNG Combobox Agreement 62% | Design a Combobox provider (P0) |
| Shadow DOM Recovery Rate 31% | Investigate Shadow DOM signal capture |
| Provider X contributes < 2% | Evaluate and retune or deprecate |

New providers are P0 Operational work. The registry was designed for exactly this.  
Adding a provider does not touch the architecture.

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
| 2026-07-10 | P2 (Deferred) | ADR-006: Runtime Execution Abstraction — Approved, deferred until post-M4 Qualification |
| 2026-07-10 | P0 Integration | shadowBridge.ts — Enablement Adapter connecting execution to Resolution Platform for Shadow Mode |
| 2026-07-10 | Governance | Q0 established as reusable release gate; Golden Q0 history structure created |

All future entries in this table must be classified P0 / P1 / P2.
