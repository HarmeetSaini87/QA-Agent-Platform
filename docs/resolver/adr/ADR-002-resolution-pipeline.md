# ADR-002 — Resolution Pipeline Design

**Status**: Accepted  
**Date**: 2026-07-09  
**Deciders**: Platform architecture review  
**Applies to**: Execution Platform (Phases 3A–4)

---

## Context

Traditional self-healing frameworks attempt element resolution as a single operation: try the primary selector, and if it fails, try alternatives in a fixed priority list. This produces binary outcomes (found / not found) with no signal about why a strategy succeeded or failed, making systematic improvement impossible.

The platform needed a resolution pipeline that:
- Produces a confidence score rather than a binary result
- Allows any number of candidate selectors to be evaluated simultaneously
- Makes the resolution decision explicit and policy-driven
- Captures enough metadata to power future analytics and policy evolution

Three structural options were evaluated:

**Option A — Sequential fallback chain**: Try T1 selector, on failure try T2, on T2 failure try T3 (DOM similarity), on T3 failure invoke LLM. Each tier is independent and has no knowledge of others.

**Option B — Scored candidate set**: Generate all plausible selectors from recorded signals, score each against current DOM evidence, pick the highest-confidence winner.

**Option C — Hybrid**: Generate candidates (Option B), score them (Option B), but decision-making uses Option A's fallback structure as a recovery backstop.

---

## Decision

**Option C — Hybrid pipeline** was chosen, implemented as four distinct phases:

```
Phase 3A: Candidate Generation   — pure function, no DOM access
Phase 3B: Evidence Evaluation    — pure function, scores each candidate
Phase 3C: Decision Engine        — pure function, applies DecisionPolicy
Phase 4:  Recovery Strategies    — async, DOM-accessible, last resort
```

The pipeline returns one of five outcomes:

| Outcome | Meaning | Next step |
|---|---|---|
| `RESOLVED` | High-confidence winner found | Return locator |
| `RESOLVED_LEGACY` | Feature flag off | Return raw selector |
| `RESOLVED_VIA_*` | Recovery strategy succeeded | Return recovered locator |
| `FAILED_*` | All strategies exhausted | Throw or return null |
| (never returned) | Recovery in progress | Internal state only |

Phases 3A, 3B, 3C are **pure functions** — they import no Playwright types and are unit-testable without a browser. Phase 4 is the only phase that touches the live DOM.

---

## Alternatives Considered

**Option A (sequential fallback)**: Rejected as primary path. It preserves the binary outcome problem. The system learns nothing about which tier succeeded across executions. More critically, T1 failing and T2 succeeding is indistinguishable from T1 succeeding — there is no confidence measurement.

Retained as a conceptual influence: T1 and T2 map to candidate generation, T3 maps to `HealingStrategy`, T4 maps to a future `LLMStrategy`. The tiers are not replaced — they are promoted to first-class registry entries.

**Pure Option B**: Considered but insufficient alone. Scoring requires DOM access for some signals, which the pure-function phases cannot do. Recovery strategies (PipelineRetry, HealingStrategy) are intrinsically async and DOM-dependent. Forcing them into the scoring phase would violate phase purity.

---

## Consequences

**Positive**:
- Every resolution produces a confidence score, enabling analytics.
- Decision policy is externalized (`DecisionPolicy`) and versioned — policy evolution does not require code changes.
- Phases 3A/B/C are unit-testable without Playwright or a browser.
- Feature flag (`resolverEnabled`) allows safe incremental rollout.
- Legacy execution path is always available as a fallback.

**Negative**:
- Four-phase pipeline adds latency vs direct `page.locator()`. Acceptable at < 50ms p90 (target established in performance baseline).
- Evidence evaluation requires recorded signals. Steps recorded before Phase 2 (signal persistence) have no signals and fall back to CSS-only scoring.

**Constraints**:
- The Decision Engine is the **only** component that selects a winning candidate. No other component may inspect scored candidates and pick one.
- Phases 3A, 3B, 3C must never import `playwright`. Adding DOM access to these phases requires an Architecture Stabilization Review.
