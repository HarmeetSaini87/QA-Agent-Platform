# ADR-001 — Provider Architecture

**Status**: Accepted  
**Date**: 2026-07-09  
**Deciders**: Platform architecture review  
**Applies to**: All platforms — Recording, Execution, Observability, Analytics, Intelligence

---

## Context

Test automation frameworks traditionally encode element location logic as imperative code: `driver.findElement(By.id("submit"))`. When the DOM changes, every location site breaks independently, and there is no structured way to understand which location strategies work well or fail frequently.

The platform needed a mechanism for:
- Capturing multiple forms of evidence about an element (ARIA, text, CSS, image, etc.)
- Evaluating that evidence independently so failures in one signal don't corrupt others
- Extending support to new frameworks or DOM patterns without modifying core logic
- Making the extension surface explicit and consistent across all subsystems

Several approaches were evaluated:

**Option A — Monolithic handlers**: A single function per subsystem (e.g., `collectAllSignals()`) containing all evidence collection logic as a chain of if/else branches.

**Option B — Strategy pattern with classes**: Typed strategy objects registered via a dependency injection container.

**Option C — Plain-object registry**: Lightweight objects conforming to `{ name, priority, collect/evaluate/observe/recommend }` registered in a sorted array.

---

## Decision

**Option C — Plain-object registry** was chosen for all five platforms.

Every extensible subsystem exposes a named registry constant:

| Subsystem | Registry | Method |
|---|---|---|
| Recording | `SIGNAL_PROVIDERS` | `collect(ctx)` |
| Candidate generation | `CANDIDATE_PROVIDERS` | `collect(ctx)` |
| Evidence evaluation | `SCORING_PROVIDERS` | `evaluate(candidate, ctx, policy)` |
| Recovery | `RECOVERY_STRATEGIES` | `canHandle(decision, ctx)` + `recover(decision, ctx)` |
| Observation | `OBSERVATION_PROVIDERS` | `observe(metrics)` |
| Recommendation | `RECOMMENDATION_PROVIDERS` | `recommend(observations)` |

Every provider in every registry:
- Has a `name` (string) and `priority` (number, higher = runs first)
- Has a single-responsibility method with a typed context input
- Must never throw — failures are isolated in try/catch by the coordinator or engine
- Is independently unit-testable without browser, filesystem, or network

---

## Alternatives Considered

**Option A (monolithic)**: Rejected. Every new framework requires modifying core logic. Impossible to test strategies in isolation. Failure of one signal path contaminates others.

**Option B (DI with classes)**: Rejected. Adds constructor complexity and inheritance hierarchies without meaningful benefit. TypeScript interfaces already enforce the contract without class syntax. The lifecycle is simple enough that dependency injection is overhead rather than value.

---

## Consequences

**Positive**:
- Adding a new framework = adding one provider to one registry. Core code is never modified.
- Every provider is independently unit-testable.
- Failure isolation is structural: one provider failure is a logged warning, not a pipeline halt.
- The registry pattern is the same across all five platforms, making the codebase learnable by analogy.

**Negative**:
- Providers interact through shared context objects, not typed message passing. A provider that misreads the context will produce wrong output silently.
- Priority ordering is implicit. Two providers at the same priority have undefined relative order.

**Constraints**:
- Providers must remain stateless. If a provider needs to accumulate state across calls, that state belongs in the context object, not the provider.
- Providers must never import from sibling providers. Inter-provider dependencies create coupling that breaks the isolation guarantee.
