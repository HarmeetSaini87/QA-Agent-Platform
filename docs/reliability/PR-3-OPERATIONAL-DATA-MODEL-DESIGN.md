# PR-3 — Canonical Operational Data Model (Design)
**Status:** DESIGN — FROZEN PRINCIPLES, pending schema-contract approval. **No implementation in this PR.**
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
  eventId:          string;        // unique per event — immutability/dedup key (principle 3)
  producer:         'healing' | 'resolver' | 'widget';   // discriminator (principle 2)
  producerVersion:  number;        // the producer payload's own schema version

  // Identity / correlation (principle 1) — the join surface
  locatorId:        string;        // UNIVERSAL key — every producer has it
  executionId:      string | null; // run scope; null for record-time (widget)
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

## 9. Open questions (for the design review — resolve before implementation)

1. **`eventId` generation** — UUID vs deterministic hash(producer+locatorId+occurredAt)? (Determinism aids dedup/idempotency.)
2. **Storage layout** — keep three NDJSON streams with the envelope embedded (recommended: preserves producer ownership + existing consumers), or one merged append log partitioned by producer? (§ charter open question — this design leans "three streams, common envelope.")
3. **Timestamp source of truth** — `occurredAt` set by producer at event time; `persistedAt` at sink write. Confirm clock source (server vs spec-process) for cross-stream ordering.
4. **`executionId` unification** — Resolver uses `executionId`+`sessionId`; Healing uses `runId`. Confirm one canonical run identifier (recommend `executionId` = the suite run UUID) and map `runId`→`executionId` at the healing emit boundary.
5. **Widget run-scope** — Widget is record-time (no run). Confirm it stays `executionId: null` (correlates by locatorId only), or whether a "recordingId" is worth adding as a parallel record-time scope.

## 10. Scope boundary

**PR-3 is design only.** No schema is implemented, no producer is modified, no sink is changed. Implementation is a later Platform Readiness item or an early Phase-2 Track-A work package, gated on: (a) approval of this envelope contract, (b) the new ADR, (c) resolution of §9. Freezing the model now satisfies the charter's schema-first rule so W0 Track 3 emits into a stable shape.
