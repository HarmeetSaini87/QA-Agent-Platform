# ADR-001 — Widget Intelligence Platform

**Status**: Accepted  
**Date**: 2026-07-11  
**Deciders**: Platform architecture review  
**Applies to**: Element Reliability Platform — Widget Intelligence subsystem

---

## Context

The Execution Reliability Platform (Resolver ADRs 001–006) answers one question:
*"How do I find this element reliably across DOM changes?"*

A second, orthogonal question had no platform: *"What kind of element is this?"*

This distinction matters because different widget types require fundamentally different interaction
strategies, assertion approaches, and healing heuristics. A combobox, a date picker, a rich-text
editor, and a star rating widget may all appear as a single `<div>` in the DOM, but they behave
entirely differently and their element contracts are entirely different.

The existing Phase 2A implementation introduced:
- `WIDGET_RULES` — four semantic detectors in `content_script.js` (TOGGLE, RICH TEXT, MULTISELECT,
  STAR RATING)
- `resolveWidget()` — returns the first matching rule name as a plain string or `null`
- `widgetRule?: string | null` — stored on the Locator record
- `frameworkHints?: FrameworkHints | null` — framework-level detection stored on the Locator record

These are evidence collection mechanisms. They record observations. They do not classify widgets,
do not understand widget behavior, and do not produce any artifact that execution can consume to
make decisions about interaction strategy.

Three approaches to extending this were evaluated:

**Option A — Rule expansion**: Grow WIDGET_RULES to 40+ framework-specific rules (primeng-dropdown,
material-datepicker, ant-select, etc.) with direct framework-to-widget mappings.

**Option B — Global mapping table**: A registry that maps (frameworkHint × widgetRule) tuples to
widget types and interaction strategies.

**Option C — Evidence-driven provider pipeline**: Extend the existing evidence (WidgetEvidence),
run an isolated provider pipeline that interprets the evidence, and produce a typed WidgetModel
as an immutable recorded artifact — mirroring the philosophy of the Resolver Platform.

---

## Decision

**Option C** was chosen. The Widget Intelligence Platform introduces three new artifacts and one
new pipeline, all operating server-side at recorder ingest time.

### Platform Position

```
AI Agent Platform
│
├── Recording Platform          (content_script.js, /api/recorder/step)
│
├── Element Reliability Platform
│      │
│      └── Widget Intelligence  ← this ADR
│
├── Execution Reliability Platform
│      │
│      ├── Resolver, Healing, Telemetry, Intelligence, Qualification
│      └── (governed by docs/resolver/adr/)
│
└── [Future] Assertion Platform
```

Widget Intelligence answers "What is this element?" — a different question from the Resolver's
"How do I find this element?" These are peer platforms, not a hierarchy.

---

## Architecture

### Bounded Contexts

| Context | Responsibility | Storage |
|---|---|---|
| Browser (content_script.js) | Collect DOM evidence, detect semantics, capture framework hints, capture signals | — |
| Recorder ingest (recorderParser.ts → widgetAnalyzer.ts) | Run Widget Providers, run Widget Decision Engine, produce WidgetModel | LocatorRecord |
| Locator Store | Persist immutable recorder metadata | locators.json |
| Execution | Consume stored WidgetModel only | — |

### Pipeline

```
Browser (recording time)
    │
    ▼  content_script.js captures:
    │    · widgetRule (semantic detector match)
    │    · frameworkHints (framework detection)
    │    · signals (DOM signal collection)
    │    · DOM observations
    ▼
WidgetEvidence                          ← immutable; POSTed with recorder step
    │
    ▼  server-side, in widgetAnalyzer.ts:
    │
    ├── WidgetProvider A .analyze(evidence) → WidgetContribution | null
    ├── WidgetProvider B .analyze(evidence) → WidgetContribution | null
    ├── WidgetProvider C .analyze(evidence) → null
    └── WidgetProvider N .analyze(evidence) → WidgetContribution | null
    │
    ▼
Widget Decision Engine                  ← selects winner from contributions
    │
    ▼
WidgetModel                             ← immutable; persisted on LocatorRecord
    │
    ▼
Locator Store
```

### Artifacts

**WidgetEvidence** — Immutable recorder metadata produced by `content_script.js`. Contains all
raw DOM observations about the recorded element. Stored on the LocatorRecord. Never recomputed
after recording.

```typescript
interface WidgetEvidence {
  widgetRule:      string | null;        // matched semantic detector name, or null
  frameworkHints:  FrameworkHints;       // framework detection (primeng, material, etc.)
  signals:         SignalMap | null;     // DOM signal collection (role, aria-*, text, etc.)
  confidence:      number;               // detector match confidence (0–100)
  matchedDetectors: string[];            // names of all detectors that matched
}
```

**WidgetContribution** — Output of a single WidgetProvider's analysis. Returned as `null` if the
provider has no claim on the evidence.

```typescript
interface WidgetContribution {
  provider:    string;           // provider name (e.g. 'ComboboxProvider')
  widgetType:  string;           // canonical widget type (e.g. 'combobox', 'datepicker')
  framework:   string | null;    // detected framework (e.g. 'primeng', 'material', null)
  score:       number;           // provider confidence 0–100
  capabilities: string[];        // what this widget can do (e.g. ['select', 'search', 'multi'])
  interactionHints: Record<string, unknown>;  // provider-specific hints for execution
  reason:      string;           // human-readable explanation for the classification
}
```

**WidgetModel** — The final, authoritative classification of the recorded element. Output of the
Widget Decision Engine. Persisted on the LocatorRecord. Consumed by execution, healing, and
future assertion subsystems.

```typescript
interface WidgetModel {
  widgetType:       string;           // canonical classification (e.g. 'combobox')
  framework:        string | null;    // detected framework, or null if framework-agnostic
  winningProvider:  string;           // provider that produced the winning contribution
  score:            number;           // winner's confidence score
  capabilities:     string[];         // what this widget can do
  interactionHints: Record<string, unknown>;  // stable hints for execution
  modelVersion:     number;           // schema version for forward compatibility
}
```

### LocatorRecord evolution

```typescript
interface LocatorRecord {
  // existing fields — unchanged
  selector:        string;
  signals?:        SignalMap | null;
  widgetRule?:     string | null;      // Phase 2A — retained as evidence; not deprecated
  frameworkHints?: FrameworkHints | null;

  // new fields — Phase 2B+
  widgetEvidence?: WidgetEvidence | null;
  widgetModel?:    WidgetModel    | null;
}
```

`widgetRule` and `frameworkHints` are NOT migrated or removed. They remain on the record as raw
evidence and may be consumed by `WidgetEvidence` construction. Their semantics are unchanged.

---

## Laws

These constraints are permanent. Violations require a new ADR, not a code change.

**Law 1 — Widget Detection never mutates DOM.**  
`content_script.js` reads DOM state; it never writes it. Widget detection is purely observational.

**Law 2 — Widget Providers never execute Playwright.**  
Providers are pure functions. They receive evidence and return a classification or `null`. They
have no access to the browser, the page, or any runtime state.

**Law 3 — WidgetModel is immutable after recording.**  
Execution may read `widgetModel` from the LocatorRecord. It may never overwrite, patch, or
re-derive it. The only operation that replaces a WidgetModel is re-recording the locator.

**Law 4 — Framework knowledge is encapsulated inside Providers.**  
No global lookup table maps framework names to widget types or providers. A `ComboboxProvider`
owns its understanding of PrimeNG, Material, MUI, Ant Design, and native combobox patterns
internally. No other component knows or enforces that mapping.

**Law 5 — WidgetProviders are deterministic.**  
For identical WidgetEvidence and the same provider version, every WidgetProvider must produce an
identical WidgetContribution. Providers must not access DOM, browser APIs, network, filesystem,
or any mutable runtime state. A provider that evolves to v2 may legitimately produce a different
contribution from the same evidence — that is a versioned algorithm change, not a determinism
violation. This makes the pipeline cacheable, replayable, and unit-testable without a browser.

---

## Provider Contract

```typescript
interface WidgetProvider {
  /** Stable identifier — used in WidgetContribution.provider and telemetry */
  name:     string;

  /** Higher priority wins ties in Widget Decision Engine */
  priority: number;

  /**
   * Analyze the evidence and return a contribution, or null if this provider
   * has no claim on the element.
   *
   * Must be pure: same input always produces same output.
   * Must never throw: all errors are caught by the analyzer coordinator.
   */
  analyze(evidence: WidgetEvidence): WidgetContribution | null;
}

/** Registry — ordered by priority descending. New providers are appended. */
export const WIDGET_PROVIDERS: WidgetProvider[] = [];
```

There is no `canHandle()` gate. Every provider receives the same immutable WidgetEvidence and
independently returns a contribution or `null`. The Widget Decision Engine selects the winner
from all non-null contributions. Routing is evidence-driven, not detector-driven.

**Interaction hints are provider-owned metadata.** The Widget Intelligence Platform treats
`interactionHints` as an opaque value. No consumer outside the owning provider may depend on its
internal structure. If a stable common contract emerges across multiple provider implementations,
it shall be introduced by a future ADR — not anticipated here.

---

## Implementation Constraint — Analyzer Boundary

`recorderParser.ts` orchestrates. `widgetAnalyzer.ts` owns all Widget Intelligence logic.

```
recorderParser.ts
    │  calls
    ▼
widgetAnalyzer.analyze(evidence: WidgetEvidence): WidgetModel | null
    │
    ├── runs WIDGET_PROVIDERS (each provider.analyze(evidence))
    └── runs Widget Decision Engine (selects winner)
```

`recorderParser.ts` must never contain provider logic, decision logic, or framework-specific
widget knowledge. This mirrors the existing boundary:

```
shadowBridge.ts → ResolutionCoordinator   (not: shadowBridge contains resolver logic)
recorderParser.ts → widgetAnalyzer.ts     (not: recorderParser contains widget logic)
```

---

## Alternatives Considered

**Option A — Rule expansion (40+ WIDGET_RULES)**: Rejected. Framework-specific rules in the
browser extension create a maintenance burden for every new component library version. Rules must
be deployed as an extension update. The browser extension becomes a knowledge repository rather
than an evidence collector.

**Option B — Global mapping table**: Rejected. A table that maps (frameworkHint × widgetRule) to
provider creates a god object outside any provider's bounded context. Adding a new framework
requires modifying the table rather than adding a provider. Law 4 prohibits this pattern.

---

## Consequences

**Positive**:
- Adding a new widget type = one new provider. Core code is never modified.
- All intelligence is server-side TypeScript: versionable, unit-testable, deployable without
  an extension update.
- Browser extension remains lightweight: it collects evidence, never makes widget decisions.
- WidgetModel is pre-computed once at recording time; execution has zero analysis overhead.
- The pipeline is deterministic and replayable from stored WidgetEvidence.

**Negative**:
- A locator recorded before Phase 2B has no `widgetEvidence` or `widgetModel`. Execution must
  handle `widgetModel === undefined` gracefully (fall back to keyword-only interaction).
- Provider confidence scores are currently opaque integers. Without calibration data,
  "score: 82" has no statistical meaning. (Deferred to a future telemetry phase.)

---

## Deferred

The following are explicitly out of scope for this ADR:

| Item | Reason |
|---|---|
| Widget-aware assertions | Different lifecycle from interactions; separate platform scope |
| WidgetModel telemetry and governance | Requires baseline dataset from ≥30 days of recordings |
| Provider calibration / confidence scoring policy | Requires telemetry before tuning |
| Shadow Portal, Shadow Scanner, Universal Capture | Separate Element Reliability capabilities; own ADRs |
| WIDGET_PROVIDERS registry beyond initial providers | Implementation concern, not architecture |

---

## Related Documents

- [Resolver ADR-001 — Provider Architecture](../../resolver/adr/ADR-001-provider-architecture.md)
- [Resolver ADR-003 — Telemetry Separation](../../resolver/adr/ADR-003-telemetry-separation.md)
- [Phase 2B Widget Intelligence Design Spec](../specs/) *(to be written)*
