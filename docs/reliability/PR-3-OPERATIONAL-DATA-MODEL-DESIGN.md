# PR-3 — Canonical Operational Data Model (Design)
**Status:** ✅ DESIGN APPROVED & FROZEN 2026-07-15 (envelope contract + OQ-1/2/3 decided). **No implementation in this PR.**

**Freeze record (approver, 2026-07-15):**
- **Operational Correlation Law (permanent):** every operational event MUST be correlatable through `locatorId`. Execution-specific producers MAY add `operationId`/`stepId`/`pageKey`, but `locatorId` remains the canonical cross-boundary correlation identity. (Added to the conformance checklist.)
- **OQ-1 → UUID v7** for `eventId` (time-ordered occurrence identity; NOT a correlation key). Not a deterministic hash — an event is an occurrence and deserves its own identity; correlation comes from `locatorId`.
- **OQ-2 → three streams** (`healing.ndjson`, `resolver.ndjson`, `widget.ndjson`), each record prefixed by the Operational Envelope. Bounded contexts stay independent; analysis joins on the envelope.
- **OQ-3 → `operationId`** as the neutral canonical run/operation id in the envelope. Producers keep internal terminology (Resolver `executionId`, Healing `runId`, future `batchId`); the envelope normalizes them to `operationId`. Record-time Widget → `operationId: null`.
- **Reserved layer (no impl now):** `Locator → Operational Events → **Operational Index** → Analytics`. Analytics must not parse raw NDJSON forever; the Operational Index (queryable/replayable/aggregatable) is reserved as an explicit future layer.

**Addendum (approver, 2026-07-16 — WP-O2 implementation):**
- **Partitioning Law (permanent):** operational datasets are partitioned by **`occurredAt`**, never `persistedAt`. A partition answers *"what happened on day X"*, not *"what was flushed on day X"*. This is a consequence of the frozen model, not a new rule: OQ-3 already fixes cross-stream ordering to `occurredAt`, and the Operational Correlation Law joins the three streams by occurrence — so partitioning on write time would split one logical operation across two partitions whenever a producer buffers or flushes late (widget 10:59:58 / healing 11:00:01 → healing flushed 11:00:31 must not land in a different partition). (Added to the conformance checklist.)

**Date:** 2026-07-15
**Context:** Platform Readiness Sprint. Establishes the operational data model every downstream capability (validation → dataset → analytics → intelligence) depends on. Per the Phase 2 Charter **schema-first rule**, this must be frozen *before* W0 Track 3 produces real events, or early production data is lost or mis-shaped.

> This is not "how do we store NDJSON." It is: **what is the canonical operational event of the Element Reliability Platform?**

---

## 1. Frozen design principles (approver, 2026-07-15)

1. **One Operational Identity.** Every event is relatable through one primary identity model. **`locatorId` is the universal correlation key** (present in all three producers today); run/step scope adds `executionId` + `stepId`.
2. **Producers own their payload.** No oversized polymorphic schema. **Common Envelope → Producer Payload.** Each bounded context evolves its payload independently while sharing correlation.
3. **Event immutability.** Append-only. No updates, no rewrites. Corrections are new events. Keeps telemetry auditable.
4. **Correlation before aggregation.** First objective is *joinable* events, not dashboards. Aggregation is later (analytics).
5. **Canonical timestamps.** Distinguish **occurrence time** from **persistence time**.

**Open-question decision:** **Correlated datasets**, not a unified polymorphic object. Common envelope + per-producer payload. Preserves bounded contexts, enables cross-analysis via correlation IDs.

## 2. Grounding — the three producers as they exist today (reuse, don't invent)

| Producer | Event (today) | Lifecycle boundary | Identity fields present now |
|---|---|---|---|
| **Healing** | heal-log `evt` (`healed.ndjson`) + `Locator.healingStats` | play-time (per heal) | `locatorId`, `stepOrder`, `at` (ISO), `tier` |
| **Resolver** | `ResolutionEvent` (ADR-003; via `persistingTelemetryEmitter`) | play-time (per resolveElement) | `locatorId`, `stepId`, `executionId`, `sessionId`, `pageKey`, `timestamp` (ms), `eventSchemaVersion` |
| **Widget** | `WidgetClassificationRecordedEvent` (ADR-002; NDJSON sink) | record-time (per locator persist) | `locatorId`, `timestamp` (ms), `eventSchemaVersion`, `classificationVersion` |

**Shared today:** `locatorId` (all three), `timestamp`/`at` (all three, but format differs — ms vs ISO), `stepId`/`stepOrder`, `pageKey`, per-producer `eventSchemaVersion`. → the correlation basis already exists; PR-3 formalizes and canonicalizes it.

**Key lifecycle insight:** Widget is **record-time** (no run/step), Resolver + Healing are **play-time** (run + step scoped). So the envelope's run/step identity is **nullable** — Widget correlates by `locatorId` alone.

## 3. The Common Envelope (proposed contract — for approval)

```ts
interface OperationalEnvelope<P> {
  // Envelope schema (independent of producer payload versions)
  envelopeVersion:  1;
  eventId:          string;        // UUID v7 — time-ordered OCCURRENCE identity (OQ-1). Not a correlation key.
  producer:         'healing' | 'resolver' | 'widget';   // discriminator (principle 2)
  producerVersion:  number;        // the producer payload's own schema version

  // Identity / correlation (principle 1 + Operational Correlation Law) — the join surface
  locatorId:        string;        // UNIVERSAL correlation key — every producer has it (canonical spine)
  operationId:      string | null; // OQ-3 neutral run/operation id; normalizes resolver.executionId /
                                   // healing.runId / future batchId. null for record-time (widget).
  stepId:           string | null; // step scope; null for record-time
  pageKey:          string | null; // page scope

  // Canonical timestamps (principle 5)
  occurredAt:       number;        // epoch ms — when the event happened
  persistedAt:      number;        // epoch ms — when durably written (may differ)

  payload:          P;             // producer-owned; one of the three below (principle 2)
}
```

## 4. Producer payloads (REUSE existing schemas — no rewrite)

Each payload = the existing event **minus the fields hoisted to the envelope** (locatorId, timestamps, run/step ids). No content invented; the current shapes become payloads:

- **HealingPayload:** `tier` (T1–T4), `keyword`, `oldSelector`/`oldSelectorType`, `healed`/`healedType`, `confidence`, `healedBy`, `frameChain?`.
- **ResolverPayload:** the current `ResolutionEvent` decision/perf/evidence fields (`decision`, `winnerSource`, `candidateCount`, `topScore`, `ambiguityGap`, `recoveryStrategy`, `durationMs`, `providerContributions`, `shadowComparison?`, policy versions). Governed by **ADR-003** — wrapping is additive, no amendment.
- **WidgetPayload:** the current `WidgetClassificationRecordedEvent` classification fields (`decisionStatus`, `widgetType`, `provider`, `providerConfidence`, `widgetModelVersion`, `classificationVersion`, `matchedDetectors`, `topFrameworkHint`, `frameworkHints`). Governed by **ADR-002** — wrapping is additive, no amendment.

## 5. Correlation model (principle 4 — joinable first)

```
              locatorId  (universal — the Locator repository is the spine)
                 │
   ┌─────────────┼───────────────────────────────┐
   │             │                                │
 Widget        Resolver                        Healing
 (record-time) (play-time, +executionId+stepId) (play-time, +executionId+stepId)

Join examples (no aggregation — just joinability):
  • "For locator X: what did the recorder classify it as (widget), how did the
     resolver decide (resolver), and how often did it heal (healing)?"  → JOIN on locatorId
  • "In run R, step S: resolver decision + heal outcome"                → JOIN on executionId+stepId
  • "Framework reliability": widget.frameworkHints ⋈ healing outcomes    → JOIN on locatorId
```

The three streams stay separate (their NDJSON files / sinks) but every record carries the envelope, so cross-stream joins are deterministic. This is the P4 **baseline dataset** substrate — it accretes the moment producers emit envelopes.

## 6. Immutability & versioning (principle 3)

- **Append-only.** Producers never rewrite; a corrected classification/heal is a NEW envelope with a new `eventId` and later `occurredAt`. Latest-wins is a *read-time* projection, never a write-time mutation.
- **Two-level versioning:** `envelopeVersion` (correlation contract) evolves independently of each `producerVersion` (payload). A producer can bump its payload schema without touching the envelope, and vice-versa. Non-breaking = additive optional field (no bump); breaking = removal/rename (bump + ADR where governed).

## 7. Backward compatibility

- **Existing consumers keep working.** The Locator Health tab (`/api/locator-health`, `healingStats`, `healing-log.ndjson`) and the Resolver/Widget sinks read fields that remain present (in the payload). Migration path: producers emit the envelope *around* their existing object; readers that want correlation read the envelope, legacy readers read `payload.*`.
- **No breaking change to ADR-002 (widget) or ADR-003 (resolver) schemas** — the payloads are the current shapes, wrapped. Timestamp canonicalization (ISO `at` → epoch `occurredAt` for healing) is the one normalization, handled at the emit boundary.

## 8. ADR posture (needs approval — not written here)

This model spans all three bounded contexts and introduces a cross-cutting correlation contract. It is **not** covered by ADR-002/003 (those govern individual payloads). Recommendation: a **new ADR — "Operational Data Model & Correlation Envelope"** governing the envelope, identity model, immutability, and versioning. Per the conformance rule "no ADR without approval," this design *proposes* it; it is not authored until approved.

## 8b. Reserved architecture layer — Operational Index (approver, 2026-07-15)

```
Locator  →  Operational Events (3 streams)  →  [ Operational Index ]  →  Analytics
```

Analytics must never parse raw NDJSON in perpetuity. The **Operational Index** is reserved now (no implementation) as the explicit layer that makes operational events **queryable, replayable, and aggregatable**. Envelope design must not preclude it — the correlation surface (`locatorId` + `operationId` + `occurredAt`) is exactly what an index keys on. Building it is a future Phase-2 Track-A item, not now.

## 9. Open questions — RESOLVED (approver, 2026-07-15)

| OQ | Decision |
|---|---|
| 1. `eventId` generation | ✅ **UUID v7** — occurrence identity, time-ordered. Not deterministic hash. Correlation is `locatorId`, not `eventId`. |
| 2. Storage layout | ✅ **Three streams** (`healing.ndjson`, `resolver.ndjson`, `widget.ndjson`), envelope-per-record. No merged heterogeneous stream. |
| 3. Timestamp source | `occurredAt` at event time, `persistedAt` at sink write — confirmed; clock source is the emitting process (spec-process for play-time, server for record-time). Cross-stream ordering uses `occurredAt`. |
| 4. Run-id unification | ✅ **`operationId`** — neutral envelope field normalizing resolver `executionId` / healing `runId` / future `batchId`. Producers keep internal terms. |
| 5. Widget record-scope | ✅ `operationId: null` for record-time widget (correlates by `locatorId` only). No separate recordingId in v1. |

## 10. Scope boundary

**PR-3 is design only.** No schema is implemented, no producer is modified, no sink is changed. Implementation is a later Platform Readiness item or an early Phase-2 Track-A work package, gated on: (a) approval of this envelope contract, (b) the new ADR, (c) resolution of §9. Freezing the model now satisfies the charter's schema-first rule so W0 Track 3 emits into a stable shape.
