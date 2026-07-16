# Operational Platform — Implementation Spec (Bucket A)
**Status:** ACTIVE — Bucket A (build now; independent of W0 Track 3)
**Date:** 2026-07-15
**Bounded context:** `src/operational/` — a NEW bounded context. Consumes the frozen PR-3 Operational Data Model. Does NOT modify the Reliability Engine.
**Governs itself by:** `ARCHITECTURE-CONFORMANCE-CHECKLIST.md` (every WP: additive, tests-first, reuse before invent, green qualification, Operational Correlation Law).

---

## 1. The three build rules (approver, 2026-07-15)

A Bucket-A item may be built now iff:
1. It does **not** modify the Reliability Engine.
2. It does **not** depend on production evidence.
3. It **consumes** the frozen PR-3 Operational Data Model.

## 2. Architecture — new bounded context, engine untouched

```
Reliability Engine (FROZEN)                  Operational Platform (src/operational/ — NEW)
  Healing  ─┐                                   ┌─ Operational Envelope (PR-3)
  Resolver ─┤  additive fire-and-forget emit ──►├─ NDJSON sinks (3 streams)
  Widget   ─┘  (mirrors existing widget-sink)   ├─ Schema/Dataset Validator
                                                 ├─ Operational Index (query layer)
                                                 └─ Analytics Backend APIs (empty until data)
```

The engine gains only **additive emit calls** at existing persistence boundaries (the same pattern the widget `WidgetClassificationEmitter` already established). All envelope/sink/validator/index/analytics logic lives in the new module. No engine algorithm changes.

## 3. Work-package breakdown (execution order)

| WP | Deliverable | Engine change | W0 dependency |
|---|---|---|---|
| **WP-O1** | **Operational Envelope contract + Schema/Dataset Validator** (+ tests) | none | none |
| WP-O2 | NDJSON sinks (3 streams, envelope-per-record) — reuse widget `NDJSONWidgetSink` pattern | none | none |
| WP-O3 | Wire **Healing** producer (additive emit at heal-log boundary) | additive emit only | none |
| WP-O4 | Wire **Resolver** producer (additive emit at `persistingTelemetryEmitter`) | additive emit only | none |
| **WP-O5** | Wire **Widget** producer | additive emit only | **⚠️ ADR-002 deferral — needs ruling** |
| WP-O6 | Operational Index (query layer over the streams) | none | none |
| WP-O7 | Analytics Backend APIs (`/analytics/healing|widgets|frameworks|locator-health`) — return empty until data | none | none |
| WP-O8 | Dashboard Shell (pages + empty states) | none (UI) | none |
| WP-O9 | Policy Engine Framework skeleton (evaluate → decision; no rules) — reuse Resolver ADR-005 | none | none |

**Bucket B (do NOT start — needs W0 evidence):** AI, ranking, vision, new providers, new healing algorithms.

## 4. Open governance question (blocks WP-O5 only)

**ADR-002 deferred Widget-emitter wiring to "Sprint 2, post-W0-Track-3."** WP-O5 (wire Widget) contradicts that deferral. Options: (a) approver lifts the deferral (wire now, emits into the validated envelope, no real data needed to build the plumbing); or (b) WP-O5 stays deferred, Healing+Resolver wiring proceeds now. **WP-O1–O4, O6–O9 are unaffected and proceed regardless.**

## 5. WP-O1 contract (this WP)

`OperationalEnvelope<P>` per PR-3 §3 (frozen): `envelopeVersion`, `eventId` (UUID v7), `producer`, `producerVersion`, `locatorId` (mandatory — Operational Correlation Law), `operationId | null`, `stepId | null`, `pageKey | null`, `occurredAt`, `persistedAt`, `payload`.

**Validator** (`validateOperationalEnvelope`) — pure function, the "reject bad datasets" gate that must exist before the first recording:
- `locatorId` present & non-empty (Correlation Law — the one inviolable rule)
- `eventId` is a valid **UUID v7**
- `producer` ∈ {healing, resolver, widget}; `envelopeVersion === 1`; `producerVersion` is a number
- `operationId`/`stepId`/`pageKey` are `string | null`
- `occurredAt`/`persistedAt` finite positive; `persistedAt >= occurredAt`
- `payload` present
Returns `{ valid, errors[] }`. No throw — validation is data, dataset-acceptance is objective (PR-4 success criterion "0 schema violations").
