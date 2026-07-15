# Widget Intelligence Platform — Status

**Last updated:** 2026-07-11  
**Series:** W-series (independent from Resolver Q-series)

---

## Current Milestone

**Widget Intelligence Platform v1.1 — Operationally Staged**

> Architecture complete. Governance complete. Qualification complete.  
> **Awaiting first operational dataset.**

The platform is not under active development. No new code should be written until
W0 Track 3 produces a real `WidgetClassificationRecordedEvent` dataset. That dataset
is the dependency — not engineering capacity.

---

## Completed Milestones

### Platform v1.0 — Widget Intelligence Core
- **ADR-001** frozen — Widget Intelligence architecture, 5 laws, provider contract
- **Phase 2B.1** — Foundation types (WidgetEvidence, WidgetContribution, WidgetModel, WidgetDecisionResult, WidgetDecisionPolicy)
- **Phase 2B.2** — Four providers (Toggle, StarRating, MultiSelect, RichText)
- **Phase 2B.3** — Decision engine + 100-call determinism proof
- **Phase 2B.4** — Recorder integration (recorderParser.ts wired; analyzeWidget remains pure)
- **W0 Qualification** — 112 tests, 4 tracks complete, Track 3 deferred

### Platform v1.1 — Telemetry Foundation
- **ADR-002** frozen — Widget Telemetry & Intelligence Architecture, 5 decisions, event schema versioned
- **W1.0 Foundation** — `WidgetClassificationRecordedEvent`, `WidgetClassificationEmitter`, `WidgetTelemetrySink` (NDJSON, Memory, NoOp, Console), 31 telemetry tests

**Total widget tests at v1.1:** 143 / 143

---

## Frozen ADRs

| ADR | Title | Status |
|---|---|---|
| ADR-001 | Widget Intelligence Platform | ✅ Frozen |
| ADR-002 | Widget Telemetry & Intelligence Architecture | ✅ Frozen |

Breaking changes to either document require a formal ADR amendment. Local implementation decisions are insufficient.

---

## Deferred Milestones

All deferred milestones depend on the first operational dataset from W0 Track 3.
None may begin before at least one real recording session is complete.

| Milestone | Depends on | Notes |
|---|---|---|
| W0 Track 3 — real recording | Recorder extension + live AUT | Produces first `WidgetClassificationRecordedEvent` data |
| W1.0 Sprint 2 — recorder wiring | Track 3 | Wire `WidgetClassificationEmitter` into `recorderParser.ts` after persistence boundary |
| W1.1 — Aggregation | Track 3 data | `WidgetClassificationMetrics` — one canonical dataset, all reports are projections |
| W1.2 — Capability Report | W1.1 | Generated engineering artifact; replaces manually maintained planning document |
| W1.3 — ComboboxProvider design | W1.2 data | Evidence-backed; not based on engineering intuition |
| Phase 2C — Provider expansion | W1.3 | Combobox first (P0); DatePicker, Dialog, Tree, Grid follow by evidence priority |

---

## Current Blocker

**First operational dataset** — requires the recorder extension running against at least one real AUT.

Target AUTs (priority order for Track 3):
1. CKEditor / Quill / TinyMCE — validates RichTextProvider in production
2. Angular Material / PrimeNG — validates Toggle, MultiSelect coverage
3. MUI / Ant Design — mixed widget scenarios
4. AG Grid — documents future provider gap

Track 3 success checklist (defined in `W0-DEFINITION-OF-DONE.md`):
- Recorder completes normally; no performance regression
- At least one `CLASSIFIED` event and one `NO_MATCH` event
- At least one `NO_MATCH` with non-empty `matchedDetectors` (provider gap, not extension gap)
- `classificationVersion == policyVersion` on all events
- Events written exactly once; no duplicates; timestamps monotonic

---

## What to Avoid Until Track 3

| Item | Reason |
|---|---|
| Widget Aggregator (W1.1) | No events to aggregate yet |
| Widget Metrics | No data to derive metrics from |
| Capability Report | Generated from data that does not exist |
| ComboboxProvider implementation | Prioritization requires evidence, not intuition |
| Any aggregation schema design | First dataset often reveals missing fields |

---

## Current Mode

The project is currently in **Operational Hold**.

**Reason:**
- Tester unavailable.
- Operational dataset not yet available.

**Engineering rule:**
- Do not start new platform architecture.
- Do not expand providers.
- Do not build aggregation.
- Only bug fixes, documentation updates, or infrastructure improvements that do not invalidate W0 are permitted.

**Resume condition:**
- First successful W0 Track 3 recording.

---

## Architecture Invariants (Do Not Violate)

1. `analyzeWidget()` is a pure function — no telemetry, no filesystem, no side effects
2. Telemetry is emitted only after durable state transitions (ADR-002 Decision 1)
3. `classificationVersion` = `WidgetDecisionPolicy.policyVersion` in v1.x (ADR-002 Decision 2)
4. Widget intelligence chain terminates at Capability Report — no Policy or Recommendation Engine (ADR-002 Decision 3)
5. One canonical `WidgetClassificationMetrics` dataset; all reports are projections (ADR-002 Decision 4)
6. Providers never import each other (ADR-001 Law 1, enforced by `architectureValidation.test.ts`)
7. Widget semantics stay inside providers — no widgetType literals outside `src/widget/providers/` (ADR-001 Law 3)

---

## Next Engineering Milestone After Track 3

**W1.0 Sprint 2 — Recorder Wiring**

Scope (small, bounded):
- Wire `defaultWidgetEmitter.emit()` into `recorderParser.ts` after the locator persistence call
- Add integration test: locator persist → event emitted → captured in `MemoryWidgetSink`
- Validate `classificationVersion == policyVersion` in the integration path
- Run full widget test suite (must remain 143/143+)

**Not in scope for Sprint 2:**
- Aggregation
- Capability Report
- New providers

Sprint 2 should take one session. Everything else waits for data.

---

## Qualification History

| Report | Date | Status |
|---|---|---|
| W0 Definition of Done | 2026-07-11 | `docs/reliability/qualification/W0-DEFINITION-OF-DONE.md` |
| W0 Report | 2026-07-11 | `docs/reliability/qualification/W0-REPORT.md` |
| W0-001 (Track 3 live session) | Pending | `docs/reliability/qualification/history/W0-001/` |
