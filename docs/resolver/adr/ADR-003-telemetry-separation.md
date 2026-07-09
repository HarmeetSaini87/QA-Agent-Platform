# ADR-003 — Telemetry Bounded Context Separation

**Status**: Accepted  
**Date**: 2026-07-09  
**Deciders**: Platform architecture review  
**Applies to**: Observability Platform (Phase 5A)

---

## Context

Many observability systems use a single DTO that serves dual purposes: operational result metadata returned to the caller, and the persisted analytical record. This creates a tight coupling between the runtime contract (which must remain stable to avoid breaking test scripts) and the analytical schema (which must evolve to capture new metrics as the platform matures).

The platform needed telemetry that:
- Does not change the execution pipeline's return contract when new metrics are added
- Is versioned independently of the resolver version
- Can be stored in multiple backends (file, memory, future cloud) without the coordinator knowing which one
- Never causes test failure if persistence fails

---

## Decision

Two distinct types are maintained for telemetry:

| Type | Context | Lifetime | Purpose |
|---|---|---|---|
| `ResolutionTelemetry` | Runtime | Ephemeral | Pass result metadata to test caller |
| `ResolutionEvent` | Analytical | Persisted | Aggregation, insights, policy comparison |

`PersistingTelemetryEmitter` is the **only** component that crosses the boundary. It transforms `ResolutionTelemetry` → `ResolutionEvent`, adding:
- `eventSchemaVersion` — allows schema migrations to be identified post-hoc
- `resolverVersion`, `decisionPolicyVersion`, `scorePolicyVersion` — enables policy comparison across runs
- `sessionId`, `executionId` — enables cross-step grouping in analytics

The `TelemetrySink` interface (`persist(event): Promise<void>`) abstracts the storage backend. Current implementations: `NDJSONSink` (append-only NDJSON files), `MemorySink` (in-process, for tests). Future: `SQLiteSink`, `CloudSink`.

**Telemetry is fire-and-forget**: `emit()` is synchronous; `persist()` errors are swallowed inside the sink. Telemetry loss is acceptable; execution failure is not.

---

## Alternatives Considered

**Single DTO**: Rejected. Schema changes to the persisted format would require coordinated changes to the coordinator's return type, breaking any caller that destructures `ResolutionResult.telemetry`. Mixing operational and analytical concerns in one type makes both harder to evolve.

**Direct database writes from coordinator**: Rejected. Coordinator would need to import a DB driver, making it untestable without a database. Failure modes from I/O (connection failure, lock contention) would propagate into the test runner.

**Event bus / message queue**: Considered for future. Not introduced in v1.0 because: adds process complexity, no multi-process requirement exists yet, NDJSON files are sufficient for Phase 5B aggregation. Can be introduced as a new `TelemetrySink` implementation without modifying any other component.

---

## Consequences

**Positive**:
- `ResolutionTelemetry` can be extended with new runtime fields without touching `ResolutionEvent`.
- `ResolutionEvent` can gain new analytical fields without changing the coordinator's return contract.
- Storage backend is swappable without touching the coordinator or emitter.
- Sink failures are completely isolated from test execution.

**Negative**:
- Two types for what is conceptually one event requires discipline to maintain. Contributors unfamiliar with the bounded context will tend to add fields to both types simultaneously.

**Constraints**:
- `PersistingTelemetryEmitter` is the only permitted transform between the two types.
- `ResolutionCoordinator` must never import from `telemetrySink.ts` directly.
- Any addition to `ResolutionEvent` that changes its shape requires bumping `EVENT_SCHEMA_VERSION`.
