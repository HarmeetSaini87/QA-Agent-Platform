# ADR-002 — Widget Telemetry & Intelligence Architecture

**Status:** Frozen  
**Date:** 2026-07-11  
**Authors:** Harmeet Saini  
**Supersedes:** —  
**Cross-references:** ADR-001 (Widget Intelligence Platform), W1.0 Specification

---

## Context

Widget Intelligence Platform v1.0 (ADR-001) classifies recorded UI elements into typed
`WidgetModel` instances and persists them on the Locator record. The platform currently
terminates at persistence — there is no telemetry, no aggregation, and no capability
reporting.

The Resolver Platform demonstrated that classification without measurement leads to
intuition-driven engineering investment rather than evidence-driven investment. The
Widget Platform should follow the same lifecycle: classify → measure → aggregate →
report → invest.

This ADR freezes five architectural decisions that govern how Widget telemetry is
emitted, how metrics are aggregated, and how far the intelligence pipeline extends.
These decisions must be resolved before W1.0 implementation begins, because the first
real recording will be the first production event the Widget Platform ever emits.

---

## Five Decisions

---

### Decision 1 — Telemetry Emission Boundary

**Decision:** Telemetry events may only be emitted after durable state transitions.
This is a platform-wide invariant that applies to both the Resolver Platform and the
Widget Intelligence Platform.

**Rule:**
> Pure analysis components never emit telemetry. Telemetry is emitted at the
> persistence boundary, after state has become durable. Events describe outcomes,
> not internal computation.

**What this means concretely:**

| Component | May emit telemetry? | Reason |
|---|---|---|
| `analyzeWidget()` | ❌ No | Pure function; no side effects |
| `widgetDecisionEngine()` | ❌ No | Pure function |
| Provider `analyze()` | ❌ No | Pure function |
| `recorderParser.ts` persist boundary | ✅ Yes | State becomes durable here |
| `WidgetClassificationEmitter` | ✅ Yes | Dedicated boundary component |

**Corollary — Resolver Platform (retrospective validation):**
This invariant already governs the Resolver Platform. `resolutionCoordinator.ts`
emits telemetry; `DecisionEngine`, `ScoringProviders`, and `CandidateProviders`
do not. ADR-002 formalises this as a cross-platform rule.

**Why persistence-triggered, not analysis-triggered:**

A `WidgetClassificationRecordedEvent` asserts that a classification has been accepted
into the Locator Store — not merely that an analysis occurred. This distinction prevents
duplicate events from retries, re-analyses, or future streaming evaluation paths.

---

### Decision 2 — `classificationVersion` Alias

**Decision:** In Widget Intelligence Platform v1.x, `classificationVersion` in the
`WidgetClassificationRecordedEvent` schema is an alias of
`WidgetDecisionPolicy.policyVersion`.

**Rationale:**

- One source of truth: `policyVersion` already exists in `DEFAULT_WIDGET_DECISION_POLICY`
- One version bump rule: changing any scoring constant in `WidgetDecisionPolicy` bumps
  `policyVersion`, which automatically updates `classificationVersion` in all events
- Adding a new provider does not change classification policy — the scoring algorithm is
  unchanged; only the provider set grows
- No accidental divergence: two independently managed version numbers would require a
  governance rule to keep them aligned; an alias requires no such rule

**Governance escape hatch:**
If future versions require independent evolution of classification semantics and decision
policy (e.g., the scoring algorithm changes independently of threshold constants), the
two may be separated only through an explicit ADR-002 amendment. This must not be done
by convention or by local decision at implementation time.

---

### Decision 3 — Intelligence Boundary

**Decision:** Widget Intelligence terminates at a generated Capability Report. There is
no Policy Engine, no Recommendation Engine, and no automated prioritisation.

**Intelligence chain:**

```
WidgetClassificationRecordedEvent
            ↓
Aggregation (W1.1)
            ↓
WidgetClassificationMetrics
            ↓
Capability Report (W1.2)
```

**Contrast with Resolver intelligence chain:**

```
ResolutionEvent
    ↓  Aggregation
    ↓  Metrics
    ↓  Observations
    ↓  Recommendations
    ↓  Policies          ← Resolver terminates here (runtime decision)
```

The Resolver intelligence chain terminates in runtime decisions because its output
feeds back into the execution system automatically. The Widget intelligence chain
terminates in a human planning decision because its output feeds into engineering
investment decisions — which providers to build, which frameworks to prioritise.

These are fundamentally different consumers. Forcing the Widget chain to extend to
a Policy Engine would add the wrong kind of automation.

**What "no Recommendation Engine" means in practice:**

The Capability Report shows: `PrimeNG widgets appear in 41% of recordings;
21% are NO_MATCH`. Engineering decides what to build. The platform does not decide.

---

### Decision 4 — Canonical Metrics Dataset

**Decision:** Aggregation produces one canonical `WidgetClassificationMetrics` dataset.
All Capability Report views are projections over that dataset. Separate aggregation
pipelines for separate report sections are prohibited.

**Data model (conceptual):**

```
WidgetClassificationMetric (one record per unique dimension combination per window)

Dimensions:
  window              — aggregation window (e.g., "2026-08-01/7d")
  framework           — top detected framework (e.g., "primeng", "material", null)
  widgetType          — classified type (e.g., "checkbox", null for NO_MATCH)
  provider            — winning provider (e.g., "ToggleProvider", null for NO_MATCH)
  decisionStatus      — CLASSIFIED | AMBIGUOUS | LOW_CONFIDENCE | NO_MATCH
  widgetModelVersion  — WIDGET_MODEL_VERSION constant at event emission time
  classificationVersion — WidgetDecisionPolicy.policyVersion at event emission time

Measures:
  count               — number of locators classified with this dimension combination
```

**Report views as projections:**

| Report section | Group-by dimensions |
|---|---|
| Engineering summary | `decisionStatus` |
| Framework distribution | `framework` |
| Provider frequency | `provider` |
| Widget type frequency | `widgetType` |
| Framework × Decision | `framework`, `decisionStatus` |
| NO_MATCH breakdown | `framework`, `decisionStatus = NO_MATCH` |

**Enforcement rule (to be stated in W1.1 specification):**
> Aggregation produces one canonical metrics dataset. Reports are projections over
> that dataset. Engineering, framework, provider, and widget report views must never
> maintain separate aggregation pipelines.

**Why this matters:** Separate aggregation pipelines with different windows, filters,
or timing will produce inconsistent numbers across report sections. The correlation
`PrimeNG: 41% detected, 21% NO_MATCH` only holds if both numbers come from the same
underlying aggregate.

**Extensibility:** New providers and new widget types introduce new dimension values.
The schema does not change. No report redesign is required.

---

### Decision 5 — Capability Report as Generated Artifact

**Decision:** The Capability Report (W1.2) is a generated engineering artifact derived
from `WidgetClassificationMetrics`. It is not a manually maintained planning document.

**What this means:**

The earlier framing of the Widget Capability Matrix as a design document to be written
before Phase 2C is superseded. The Capability Report replaces that artifact — but it is
evidence-driven, not estimate-driven.

Before W1.2 exists, engineering planning uses estimates (Combobox is P0 because it
scores highest on all four dimensions by inspection). After W1.2 exists, engineering
planning uses the generated report as its primary input.

**Report structure (target, W1.2):**

```
Widget Capability Report
Window: 2026-08-01 → 2026-08-08 (7 days)

CLASSIFIED          62%
NO_MATCH            28%
LOW_CONFIDENCE       7%
AMBIGUOUS            3%

Provider distribution
  ToggleProvider      ██████████████  49%
  RichTextProvider    ████████        26%
  MultiSelectProvider █████           17%
  StarRatingProvider  ██               6%
  [no provider]       ██               2%  ← NO_MATCH

Framework × Decision (top 5 frameworks)
  PrimeNG    Classified 71%   NO_MATCH 24%   Other 5%
  Material   Classified 96%   NO_MATCH  2%   Other 2%
  Ant        Classified 83%   NO_MATCH 14%   Other 3%
  MUI        Classified 88%   NO_MATCH 10%   Other 2%
  Native     Classified 91%   NO_MATCH  8%   Other 1%

NO_MATCH breakdown (top unknown patterns)
  framework=primeng   matchedDetectors=[]       412 occurrences
  framework=material  matchedDetectors=[]       198 occurrences
  framework=ant       matchedDetectors=[]        89 occurrences
```

---

## Event Schema — `WidgetClassificationRecordedEvent`

Frozen at W0 / ADR-002. Breaking changes require an ADR-002 amendment.

```typescript
interface WidgetClassificationRecordedEvent {
  // Identity
  locatorId:             string;
  timestamp:             string;            // ISO 8601

  // Classification outcome
  decisionStatus:        WidgetDecisionStatus;  // CLASSIFIED | AMBIGUOUS | LOW_CONFIDENCE | NO_MATCH
  widgetType:            string | null;         // null for NO_MATCH
  provider:              string | null;         // null for NO_MATCH
  providerConfidence:    number | null;         // null for NO_MATCH

  // Versioning
  widgetModelVersion:    number;               // WIDGET_MODEL_VERSION constant
  classificationVersion: number;               // = WidgetDecisionPolicy.policyVersion

  // Evidence summary (valuable for NO_MATCH analysis)
  topFrameworkHint:      string | null;         // top framework detected by recorder, or null
  matchedDetectors:      string[];              // signals present but unclassified (key for NO_MATCH)

  // Framework context
  frameworkHints:        FrameworkHints;
}
```

**Breaking vs. non-breaking changes:**

| Change | Classification |
|---|---|
| Adding a new optional field | Non-breaking |
| Removing any field | Breaking |
| Renaming any field | Breaking |
| Changing `decisionStatus` value set | Breaking |
| Changing `widgetType` from `string` to an enum | Breaking |
| Changing `classificationVersion` alias rule | Breaking (requires ADR amendment) |

---

## Emitter Design — `WidgetClassificationEmitter`

The emitter is a thin boundary component introduced between `recorderParser.ts`
and the telemetry sink. It mirrors `PersistingTelemetryEmitter` from the Resolver Platform.

```
recorderParser.ts
      │
      ├── buildWidgetEvidence()        ← pure
      ├── analyzeWidget()              ← pure
      ├── persist(locator)             ← durable state transition
      └── WidgetClassificationEmitter.emit(event)  ← fire-and-forget
```

**Invariants:**
- Emission is fire-and-forget. Emitter failures must never reach the recorder.
- Emission occurs only after `persist()` succeeds. Failed persist → no event.
- The emitter must not be called from inside `analyzeWidget()` or any provider.

---

## Lifecycle

```
Platform v1.0 (ADR-001 + W0)
        ↓
ADR-002 ← this document
        ↓
W0 Track 3 — real recordings (event schema already governed)
        ↓
W1.0 — WidgetClassificationEmitter + event emission
        ↓
W1.1 — Aggregation → WidgetClassificationMetrics
        ↓
W1.2 — Capability Report (projections over canonical metrics)
        ↓
W1.3 — ComboboxProvider Design (evidence-backed)
        ↓
Phase 2C — Provider expansion
```

---

## Summary

ADR-002 freezes five decisions:

1. **Emission boundary** — telemetry only at durable state transitions; pure components are silent
2. **`classificationVersion` alias** — maps to `WidgetDecisionPolicy.policyVersion` in v1.x
3. **Intelligence boundary** — Widget chain ends at Capability Report; no Policy or Recommendation Engine
4. **Canonical metrics** — one aggregation dataset; all reports are projections; no separate pipelines
5. **Generated report** — Capability Report is evidence-derived, not manually maintained

These decisions collectively define how the Widget Intelligence Platform evolves
through W1.x while preserving the engineering discipline established across the project:

> **Measure first. Aggregate second. Report third. Invest fourth.**
