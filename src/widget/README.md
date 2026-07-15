# Widget Intelligence Platform

**Version:** 1.0  
**Status:** W0 Qualified  
**Series:** W-series (independent from Resolver Q-series)

---

## What This Is

The Widget Intelligence Platform answers one question per recorded element:

> **What is this element?**

This is distinct from the Resolver Platform, which answers: *How do I find this element?*

The Widget Platform classifies recorded UI elements into typed widget models (toggle, star-rating,
rich-text, multi-select) and persists them alongside the locator record. Future consumers (assertion
library, interaction planner, test code generator) use these models without re-running detection.

---

## Architecture (ADR-001)

```
Browser (recorder extension)
    ↓  WidgetEvidence (immutable, browser-collected)
recorderParser.ts   ← Phase 2B.4 wiring (pass-through, no semantics)
    ↓
widgetAnalyzer.ts   ← pure function pipeline
    ↓  WidgetDecisionResult
Locator Store       ← widgetModel + widgetEvidence persisted once
```

### Five Laws (ADR-001)

1. **Immutable evidence** — `WidgetEvidence` is never modified after construction.
2. **Provider isolation** — Providers never fail silently but also never crash the pipeline; each failure is caught individually.
3. **Determinism** — Same `WidgetEvidence` + same provider version = same `WidgetContribution`.
4. **Record once, consume many** — `WidgetModel` is computed at recorder ingest time, persisted once, never recomputed.
5. **Semantic containment** — Widget type semantics (DOM signals, class tokens, role values) live exclusively inside provider files.

---

## Module Layout

```
src/widget/
├── widgetAnalyzer.ts          # Pipeline entry point + WIDGET_PROVIDERS registry
├── widgetDecisionEngine.ts    # Pure scoring / ranking / status decision
├── widgetDecisionPolicy.ts    # All scoring constants (DEFAULT_WIDGET_DECISION_POLICY)
├── providers/
│   ├── toggleProvider.ts      # switch, checkbox, radio
│   ├── starRatingProvider.ts  # star rating widgets
│   ├── multiSelectProvider.ts # multi-select listboxes
│   └── richTextProvider.ts    # contenteditable editors (Quill, ProseMirror, CKEditor, Froala)
└── types/
    ├── widgetEvidence.ts      # WidgetEvidence + buildWidgetEvidence()
    ├── widgetContribution.ts  # WidgetContribution + validateContribution()
    ├── widgetModel.ts         # WidgetModel + WidgetDecisionMetadata
    └── widgetDecisionResult.ts # WidgetDecisionResult + WidgetDecisionStatus
```

---

## Core Types

```typescript
// Browser-side: immutable metadata collected by recorder extension
interface WidgetEvidence {
  widgetRule:          string | null;        // e.g. 'TOGGLE', 'RICH TEXT'
  frameworkHints:      FrameworkHints;
  signals:             SignalMap | null;
  detectionConfidence: number;               // 0–100
  matchedDetectors:    string[];
}

// Single provider's analysis output
interface WidgetContribution {
  provider:           string;
  widgetType:         string;                // e.g. 'checkbox', 'star-rating'
  framework:          string | null;
  providerConfidence: number;               // 0–100, server-computed
  capabilities:       string[];
  interactionHints:   Record<string, unknown>; // provider-owned, opaque
  reason:             string;
}

// Final persisted classification
interface WidgetModel {
  modelVersion:       typeof WIDGET_MODEL_VERSION;  // = 1
  widgetType:         string;
  framework:          string | null;
  winningProvider:    string;
  providerConfidence: number;
  capabilities:       string[];
  interactionHints:   Record<string, unknown>;
  allContributions:   WidgetContribution[];
  decisionMetadata:   WidgetDecisionMetadata;
}

// Pipeline output
type WidgetDecisionStatus = 'CLASSIFIED' | 'AMBIGUOUS' | 'LOW_CONFIDENCE' | 'NO_MATCH';
interface WidgetDecisionResult {
  status:         WidgetDecisionStatus;
  winner:         WidgetModel | null;
  reason:         string;
  contributions:  WidgetContribution[];
  ambiguityGap:   number | null;
}
```

---

## Adding a New Provider (Law 2 Walkthrough)

Adding a provider requires exactly two changes:

**Step 1** — Create `src/widget/providers/comboboxProvider.ts`:

```typescript
import type { WidgetProvider }      from '../widgetAnalyzer';
import type { WidgetEvidence }      from '../types/widgetEvidence';
import type { WidgetContribution }  from '../types/widgetContribution';
import type { WidgetDecisionPolicy } from '../widgetDecisionPolicy';

export const ComboboxProvider: WidgetProvider = {
  name:     'ComboboxProvider',
  priority: 80,
  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null {
    // ... detection logic
    return null;
  },
};
```

**Step 2** — Add one line to `src/widget/widgetAnalyzer.ts`:

```typescript
import { ComboboxProvider } from './providers/comboboxProvider';

export const WIDGET_PROVIDERS: WidgetProvider[] = [
  ToggleProvider,
  StarRatingProvider,
  MultiSelectProvider,
  RichTextProvider,
  ComboboxProvider,   // ← one line
];
```

No other file changes required. The decision engine, policy, and types are untouched.

---

## Scoring Policy (DEFAULT_WIDGET_DECISION_POLICY)

| Constant | Value | Meaning |
|---|---|---|
| `semanticMatchScore` | 95 | widgetRule exact match |
| `signalMatchScore` | 75 | role/aria signal match |
| `partialSignalScore` | 70 | partial signal match |
| `minConfidenceThreshold` | 60 | below = LOW_CONFIDENCE |
| `ambiguityMargin` | 10 | top-2 within 10 = AMBIGUOUS |
| `policyVersion` | 1 | bump on any scoring change |

---

## Versioning Protocol

- `WIDGET_MODEL_VERSION` in `widgetTypes/widgetModel.ts` is a compile-time constant.
- Bump this constant when the `WidgetModel` shape changes in a breaking way.
- Old locator records without `widgetModel` are valid — the field is optional.
- Never backfill `widgetModel` on existing locators without an explicit migration.

---

## W0 Qualification Baseline (2026-07-11)

| Metric | Value |
|---|---|
| Widget tests | 112 / 112 passing |
| `buildWidgetEvidence()` median | ~0.001 ms |
| `analyzeWidget()` median | ~0.002 ms |
| Combined recorder overhead | ~0.001 ms |
| All three ADR-001 laws | Validated by automated tests |
| Track 3 (real recordings) | Pending recorder extension |
