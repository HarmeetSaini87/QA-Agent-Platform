# Phase 2B — Widget Intelligence Platform: Design Specification

**Date**: 2026-07-11  
**Status**: Draft — pending review  
**ADR Reference**: [ADR-001 — Widget Intelligence Platform](../adr/ADR-001-widget-intelligence-platform.md)  
**Milestone**: Phase 2B — Analyzer Core + Initial Providers  
**Revision**: 2 (incorporates six refinements from architecture review)

---

## Purpose

ADR-001 froze the architecture: bounded contexts, artifact contracts, five laws, provider interface,
and module boundary rule. This spec translates that architecture into implementation decisions.
It answers: which files, which types, which logic, which sequence, and which tests.

Nothing in this spec may contradict ADR-001. If a conflict is found during implementation, the
spec is wrong — not the ADR.

---

## Scope

Phase 2B delivers:

1. The `widgetAnalyzer.ts` module (pipeline coordinator)
2. The `WidgetDecisionEngine` (winner selection, returns `WidgetDecisionResult`)
3. `DefaultWidgetDecisionPolicy` (all scoring constants and thresholds)
4. Four initial providers — one per existing semantic detector
5. All supporting types (`WidgetEvidence`, `WidgetContribution`, `WidgetModel`, `WidgetDecisionResult`)
6. Contribution validation before ranking
7. Persistence wiring in `recorderParser.ts`
8. Unit tests, determinism tests, and integration tests

Phase 2B does **not** deliver:
- `ComboboxProvider`, `DatePickerProvider`, `GridProvider`, or any framework-specific provider
- Widget-aware assertions
- Execution-side consumption of `WidgetModel`
- Provider telemetry or governance pipeline

Those are Phase 2C and beyond.

---

## Module Layout

```
src/
  widget/
    widgetAnalyzer.ts          ← pipeline coordinator; owns WIDGET_PROVIDERS registry
    widgetDecisionEngine.ts    ← winner selection; policy-driven; returns WidgetDecisionResult
    widgetDecisionPolicy.ts    ← DefaultWidgetDecisionPolicy (all constants in one place)

    providers/
      toggleProvider.ts
      richTextProvider.ts
      multiSelectProvider.ts
      starRatingProvider.ts

    types/
      widgetEvidence.ts          ← WidgetEvidence + buildWidgetEvidence()
      widgetContribution.ts      ← WidgetContribution + validateContribution()
      widgetModel.ts             ← WidgetModel + WidgetDecisionMetadata
      widgetDecisionResult.ts    ← WidgetDecisionResult + WidgetDecisionStatus
```

### Registry placement

`WIDGET_PROVIDERS` lives inside `widgetAnalyzer.ts` — consistent with every existing registry:

| Registry | File |
|---|---|
| `CANDIDATE_PROVIDERS` | `candidateCollector.ts` |
| `SCORING_PROVIDERS` | `evidenceEvaluator.ts` |
| `OBSERVATION_PROVIDERS` | `observationEngine.ts` |
| `RECOMMENDATION_PROVIDERS` | `recommendationEngine.ts` |
| `WIDGET_PROVIDERS` | `widgetAnalyzer.ts` |

A separate `widgetProviderRegistry.ts` would break this convention without benefit.

---

## Architectural Invariant — Pure Analyzer

`analyzeWidget()` is a pure function.

```
WidgetEvidence → analyzeWidget() → WidgetDecisionResult
```

No filesystem, no database, no recorder, no Playwright, no logger, no telemetry, no locator
store — zero side effects inside the analyzer or its providers. The only component permitted
to persist is `recorderParser.ts`. This makes the pipeline replayable, benchmarkable, and
unit-testable without any infrastructure.

---

## Type Contracts

### Confidence vocabulary

Two distinct confidence concepts coexist in this pipeline. They must never share a field name:

| Concept | Field | Owner | Meaning |
|---|---|---|---|
| Detection confidence | `detectionConfidence` | `WidgetEvidence` | How certain the browser-side detector was when it matched a semantic rule |
| Provider confidence | `providerConfidence` | `WidgetContribution` | How certain a server-side provider is in its widget classification |

These are independent axes. A low `detectionConfidence` (no rule matched) does not prevent a
provider from returning a high `providerConfidence` if signal evidence is strong.

---

### WidgetEvidence (`widgetEvidence.ts`)

```typescript
export interface WidgetEvidence {
  /** Matched semantic detector name from WIDGET_RULES, or null */
  widgetRule:          string | null;

  /** Framework detection snapshot from detectFramework() */
  frameworkHints:      FrameworkHints;

  /** DOM signal collection (role, aria-*, innerText, classTokens, etc.) */
  signals:             SignalMap | null;

  /**
   * Browser-side detection confidence (0–100).
   * 100 = a WIDGET_RULES entry matched; 0 = no rule matched.
   * Phase 2B: binary. Phase 2C+ may introduce graded detection.
   */
  detectionConfidence: number;

  /** All WIDGET_RULES entries that matched (may be more than one) */
  matchedDetectors:    string[];
}

export function buildWidgetEvidence(event: RecorderEvent): WidgetEvidence {
  return {
    widgetRule:          event.widgetRule ?? null,
    frameworkHints:      event.frameworkHints ?? emptyFrameworkHints(),
    signals:             event.signals ?? null,
    detectionConfidence: event.widgetRule ? 100 : 0,
    matchedDetectors:    event.widgetRule ? [event.widgetRule] : [],
  };
}
```

---

### WidgetContribution (`widgetContribution.ts`)

```typescript
export interface WidgetContribution {
  /** Provider name — must match the provider's `name` field */
  provider:          string;

  /** Canonical widget type (e.g. 'toggle', 'rich-text', 'multi-select', 'star-rating') */
  widgetType:        string;

  /** Detected framework, or null if framework-agnostic */
  framework:         string | null;

  /**
   * Provider's confidence in this classification (0–100).
   * Values come from DefaultWidgetDecisionPolicy constants — not hardcoded in providers.
   */
  providerConfidence: number;

  /** Behavioral capabilities this widget supports */
  capabilities:      string[];

  /**
   * Provider-owned opaque metadata.
   * Per ADR-001: no consumer outside the owning provider may depend on its structure.
   */
  interactionHints:  Record<string, unknown>;

  /** Human-readable classification explanation — for debugging and tests */
  reason:            string;
}

/**
 * Validate a WidgetContribution before it enters the Decision Engine.
 * Returns true if valid. Logs and returns false if malformed.
 * Prevents one bad provider from corrupting the ranking.
 */
export function validateContribution(c: WidgetContribution): boolean {
  if (!c.provider || typeof c.provider !== 'string') return false;
  if (!c.widgetType || typeof c.widgetType !== 'string') return false;
  if (typeof c.providerConfidence !== 'number') return false;
  if (c.providerConfidence < 0 || c.providerConfidence > 100) return false;
  if (!Array.isArray(c.capabilities)) return false;
  return true;
}
```

---

### WidgetDecisionMetadata and WidgetModel (`widgetModel.ts`)

```typescript
export const WIDGET_MODEL_VERSION = 1;

export interface WidgetDecisionMetadata {
  /** Total number of valid contributions evaluated */
  candidateCount:  number;

  /** Score gap between winner and runner-up; null if < 2 contributions */
  ambiguityGap:    number | null;

  /** Policy version used for this decision — enables replay */
  policyVersion:   number;

  /** Human-readable explanation of why this widget type was selected */
  decisionReason:  string;
}

export interface WidgetModel {
  modelVersion:       typeof WIDGET_MODEL_VERSION;
  widgetType:         string;
  framework:          string | null;
  winningProvider:    string;
  providerConfidence: number;
  capabilities:       string[];
  interactionHints:   Record<string, unknown>;

  /** All valid contributions from this run — preserved for explainability */
  allContributions:   WidgetContribution[];

  /** Decision metadata — for governance, debugging, and future telemetry */
  decisionMetadata:   WidgetDecisionMetadata;
}
```

> **Why preserve `allContributions`?** The Resolver Platform's ability to diagnose classification
> errors depends entirely on preserved evidence chains. Starting that discipline now costs nothing
> in storage and avoids the pattern of "wish we had kept this" that appeared in Resolver v0.

---

### WidgetDecisionResult (`widgetDecisionResult.ts`)

```typescript
export type WidgetDecisionStatus =
  | 'CLASSIFIED'      // winner found above minConfidenceThreshold
  | 'AMBIGUOUS'       // winner found but gap < ambiguityMargin
  | 'LOW_CONFIDENCE'  // winner found but score < minConfidenceThreshold
  | 'NO_MATCH';       // no valid contribution returned by any provider

export interface WidgetDecisionResult {
  status:          WidgetDecisionStatus;

  /** Populated when status === 'CLASSIFIED' or 'AMBIGUOUS' */
  winner:          WidgetModel | null;

  /** Human-readable explanation of the decision outcome */
  reason:          string;

  /** All valid contributions evaluated (empty for NO_MATCH) */
  contributions:   WidgetContribution[];

  /** Score gap between top 2 contributions; null for NO_MATCH or single contribution */
  ambiguityGap:    number | null;
}
```

> `recorderParser.ts` persists `result.winner` when status is `CLASSIFIED`. On `AMBIGUOUS`,
> it may optionally persist the winner with a flag (implementation detail for Phase 2C). On
> `LOW_CONFIDENCE` and `NO_MATCH`, no `widgetModel` is written to the Locator.

---

## Decision Policy (`widgetDecisionPolicy.ts`)

All numeric constants live here. Providers never contain literal score numbers.

```typescript
export interface WidgetDecisionPolicy {
  /** Minimum providerConfidence required to produce a WidgetModel */
  minConfidenceThreshold: number;

  /** Score gap below which two contributions are considered ambiguous */
  ambiguityMargin:        number;

  /** Score assigned when a semantic detector rule matched */
  semanticMatchScore:     number;

  /** Score assigned when matched via direct signal evidence only (no rule match) */
  signalMatchScore:       number;

  /** Score assigned for partial signal match (some but not all expected signals present) */
  partialSignalScore:     number;

  /** Policy schema version — written into WidgetDecisionMetadata for replay */
  policyVersion:          number;
}

export const DEFAULT_WIDGET_DECISION_POLICY: WidgetDecisionPolicy = {
  minConfidenceThreshold: 60,
  ambiguityMargin:        10,
  semanticMatchScore:     95,
  signalMatchScore:       75,
  partialSignalScore:     70,
  policyVersion:          1,
};
```

---

## Provider Contract (updated)

Providers now receive the policy as a second argument — consistent with how `SCORING_PROVIDERS`
receive policy in `evidenceEvaluator.ts`. This eliminates all hardcoded numbers from provider code.

```typescript
export interface WidgetProvider {
  name:     string;
  priority: number;

  /**
   * Analyze evidence using policy-defined scoring constants.
   * Must be pure. Must not throw.
   */
  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null;
}

export const WIDGET_PROVIDERS: WidgetProvider[] = [
  ToggleProvider,        // priority 80
  RichTextProvider,      // priority 80
  MultiSelectProvider,   // priority 80
  StarRatingProvider,    // priority 80
];
```

---

## Pipeline — Implementation Sequence

### Entry point: `recorderParser.ts`

```typescript
// Inside parseRecorderEvent(), after signals are resolved:
const widgetEvidence = buildWidgetEvidence(event);
const decisionResult = analyzeWidget(widgetEvidence);

locator.widgetEvidence = widgetEvidence;
locator.widgetModel    = decisionResult.status === 'CLASSIFIED'
  ? decisionResult.winner
  : undefined;
```

`recorderParser.ts` never contains provider logic. It calls `buildWidgetEvidence()` and
`analyzeWidget()` as black boxes and persists only what the Decision Engine classified.

### `widgetAnalyzer.ts` — Pipeline Coordinator

```typescript
export function analyzeWidget(
  evidence: WidgetEvidence,
  policy:   WidgetDecisionPolicy = DEFAULT_WIDGET_DECISION_POLICY,
): WidgetDecisionResult {

  const contributions: WidgetContribution[] = [];
  const sorted = WIDGET_PROVIDERS.slice().sort((a, b) => b.priority - a.priority);

  for (const provider of sorted) {
    try {
      const contribution = provider.analyze(evidence, policy);
      if (contribution !== null && validateContribution(contribution)) {
        contributions.push(contribution);
      }
    } catch (_) {
      // Provider failure is isolated — pipeline continues (ADR-001 Law 2)
    }
  }

  return widgetDecisionEngine(contributions, policy);
}
```

### `widgetDecisionEngine.ts` — Winner Selection

```typescript
export function widgetDecisionEngine(
  contributions: WidgetContribution[],
  policy:        WidgetDecisionPolicy,
): WidgetDecisionResult {

  if (contributions.length === 0) {
    return {
      status: 'NO_MATCH',
      winner: null,
      reason: 'No provider returned a valid contribution',
      contributions: [],
      ambiguityGap: null,
    };
  }

  // Sort descending by providerConfidence; ties broken by registry insertion order (stable sort)
  const ranked   = [...contributions].sort((a, b) => b.providerConfidence - a.providerConfidence);
  const winner   = ranked[0];
  const runnerUp = ranked[1] ?? null;
  const gap      = runnerUp ? winner.providerConfidence - runnerUp.providerConfidence : null;

  const decisionMetadata: WidgetDecisionMetadata = {
    candidateCount:  contributions.length,
    ambiguityGap:    gap,
    policyVersion:   policy.policyVersion,
    decisionReason:  '',   // filled below
  };

  if (winner.providerConfidence < policy.minConfidenceThreshold) {
    decisionMetadata.decisionReason = `Winner score ${winner.providerConfidence} below threshold ${policy.minConfidenceThreshold}`;
    return {
      status: 'LOW_CONFIDENCE',
      winner: null,
      reason: decisionMetadata.decisionReason,
      contributions,
      ambiguityGap: gap,
    };
  }

  const isAmbiguous = gap !== null && gap < policy.ambiguityMargin;
  const status: WidgetDecisionStatus = isAmbiguous ? 'AMBIGUOUS' : 'CLASSIFIED';

  decisionMetadata.decisionReason = isAmbiguous
    ? `${winner.provider} won with score ${winner.providerConfidence} but gap to runner-up is only ${gap} (margin: ${policy.ambiguityMargin})`
    : `${winner.provider} classified as ${winner.widgetType} with score ${winner.providerConfidence}`;

  const model: WidgetModel = {
    modelVersion:       WIDGET_MODEL_VERSION,
    widgetType:         winner.widgetType,
    framework:          winner.framework,
    winningProvider:    winner.provider,
    providerConfidence: winner.providerConfidence,
    capabilities:       winner.capabilities,
    interactionHints:   winner.interactionHints,
    allContributions:   contributions,
    decisionMetadata,
  };

  return { status, winner: model, reason: decisionMetadata.decisionReason, contributions, ambiguityGap: gap };
}
```

---

## Failure Modes

| Scenario | Behavior |
|---|---|
| No provider returns a contribution | `NO_MATCH`; `widgetModel` not written to Locator |
| Provider returns `null` | Skipped; not an error |
| Provider returns malformed contribution (bad score, empty type, null capabilities) | `validateContribution()` rejects it; skipped; pipeline continues |
| Provider score out of range (e.g. 190) | `validateContribution()` rejects it |
| Provider throws an exception | Caught; provider's turn skipped; pipeline continues |
| Winner score < `minConfidenceThreshold` | `LOW_CONFIDENCE`; `widgetModel` not written |
| Two contributions within `ambiguityMargin` | `AMBIGUOUS`; winner still produced but status signals uncertainty |
| Exactly one contribution | `ambiguityGap: null`; never ambiguous; CLASSIFIED if score ≥ threshold |
| `signals: null` | Providers handle gracefully; not an error |
| `frameworkHints` all false / unknown | Providers handle gracefully; framework-agnostic providers still run |
| `widgetRule: null` | `detectionConfidence: 0`; providers still run via signals |
| Corrupted RecorderEvent | `buildWidgetEvidence()` uses `?? null` / `?? emptyFrameworkHints()` defaults; never throws |

---

## Initial Provider Set

Four providers — one per existing semantic detector. Scores come from `policy`, not literals.

### ToggleProvider

```typescript
export const ToggleProvider: WidgetProvider = {
  name: 'ToggleProvider', priority: 80,

  analyze(evidence, policy) {
    const role = evidence.signals?.['role']?.value;
    const tag  = evidence.signals?.['tagName']?.value;
    const type = evidence.signals?.['inputType']?.value;

    const isSwitch   = role === 'switch';
    const isCheckbox = (tag === 'input' && type === 'checkbox') || role === 'checkbox';
    const isRadio    = (tag === 'input' && type === 'radio') || role === 'radio';
    const hasRule    = evidence.widgetRule === 'TOGGLE';

    if (!isSwitch && !isCheckbox && !isRadio && !hasRule) return null;

    const widgetType = isSwitch ? 'switch' : isRadio ? 'radio' : 'checkbox';
    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider: 'ToggleProvider',
      widgetType,
      framework: null,
      providerConfidence,
      capabilities: ['toggle', 'check', 'uncheck'],
      interactionHints: {},
      reason: `${widgetType} via ${hasRule ? 'TOGGLE semantic detector' : 'ARIA/DOM signals'} (confidence ${providerConfidence})`,
    };
  },
};
```

### RichTextProvider

```typescript
export const RichTextProvider: WidgetProvider = {
  name: 'RichTextProvider', priority: 80,

  analyze(evidence, policy) {
    const hasRule     = evidence.widgetRule === 'RICH TEXT';
    const classTokens: string[] = evidence.signals?.['classTokens']?.value ?? [];
    const knownClasses = ['ql-editor', 'ProseMirror', 'cke_editable', 'fr-element'];
    const bySignal    = classTokens.some(c => knownClasses.includes(c));

    if (!hasRule && !bySignal) return null;

    const editorMap: Record<string, string> = {
      'ql-editor':    'quill',
      'ProseMirror':  'tiptap',
      'cke_editable': 'ckeditor',
      'fr-element':   'froala',
    };
    const framework = classTokens.map(c => editorMap[c]).find(Boolean) ?? null;
    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider: 'RichTextProvider',
      widgetType: 'rich-text',
      framework,
      providerConfidence,
      capabilities: ['type', 'clear', 'format'],
      interactionHints: {},
      reason: `rich-text${framework ? ` (${framework})` : ''} via ${hasRule ? 'semantic detector' : 'class signals'} (confidence ${providerConfidence})`,
    };
  },
};
```

### MultiSelectProvider

```typescript
export const MultiSelectProvider: WidgetProvider = {
  name: 'MultiSelectProvider', priority: 80,

  analyze(evidence, policy) {
    const role            = evidence.signals?.['role']?.value;
    const multiselectable = evidence.signals?.['ariaMultiselectable']?.value;
    const hasRule         = evidence.widgetRule === 'MULTISELECT';
    const bySignal        = role === 'listbox' && multiselectable === 'true';

    if (!hasRule && !bySignal) return null;

    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider: 'MultiSelectProvider',
      widgetType: 'multi-select',
      framework: null,
      providerConfidence,
      capabilities: ['select', 'deselect', 'select-multiple', 'clear-all'],
      interactionHints: {},
      reason: `multi-select via ${hasRule ? 'MULTISELECT semantic detector' : 'role=listbox + aria-multiselectable'} (confidence ${providerConfidence})`,
    };
  },
};
```

### StarRatingProvider

```typescript
export const StarRatingProvider: WidgetProvider = {
  name: 'StarRatingProvider', priority: 80,

  analyze(evidence, policy) {
    const ariaLabel = (evidence.signals?.['ariaLabel']?.value ?? '') as string;
    const hasRule   = evidence.widgetRule === 'STAR RATING';
    const looksLike = /\d+\s+stars?/i.test(ariaLabel);

    if (!hasRule && !looksLike) return null;

    const maxStarsMatch = ariaLabel.match(/(\d+)/);
    const maxStars      = maxStarsMatch ? parseInt(maxStarsMatch[1], 10) : null;
    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider: 'StarRatingProvider',
      widgetType: 'star-rating',
      framework: null,
      providerConfidence,
      capabilities: ['star-select'],
      interactionHints: { maxStars },   // stable for this provider; opaque to all others
      reason: `star-rating via aria-label "${ariaLabel}" (confidence ${providerConfidence})`,
    };
  },
};
```

---

## Versioning

```typescript
// src/widget/types/widgetModel.ts
export const WIDGET_MODEL_VERSION = 1;
```

Frozen at `1` before any provider is written. Any removal, rename, or type change to `WidgetModel`
fields requires incrementing to `2` and a note in `docs/reliability/architecture/VERSIONING.md`.

`DefaultWidgetDecisionPolicy.policyVersion = 1` is frozen separately. Policy and model versioning
are independent; a policy tuning (threshold change) does not require a model version bump.

---

## Testing Strategy

### Provider unit tests (one file per provider)

Required cases per provider:

| # | Scenario | Expected |
|---|---|---|
| 1 | `widgetRule` matches | `providerConfidence === policy.semanticMatchScore` |
| 2 | Signal-only match (no `widgetRule`) | `providerConfidence === policy.signalMatchScore` |
| 3 | Neither matches | `null` |
| 4 | `signals: null` | `null` without throwing |
| 5 | `frameworkHints` all false | Correct result (framework-agnostic providers unaffected) |
| 6 | Custom policy with different scores | `providerConfidence` reflects custom policy values |

### Contribution validation tests (`__tests__/widgetContribution.test.ts`)

| Scenario | Expected |
|---|---|
| Valid contribution | `validateContribution()` returns `true` |
| `providerConfidence: 190` | returns `false` |
| `widgetType: ""` | returns `false` |
| `capabilities: null` | returns `false` |
| Missing `provider` field | returns `false` |

### Decision Engine unit tests (`__tests__/widgetDecisionEngine.test.ts`)

| Scenario | Expected status |
|---|---|
| Single contribution above threshold | `CLASSIFIED` |
| Two contributions, gap > ambiguityMargin | `CLASSIFIED` |
| Two contributions, gap < ambiguityMargin | `AMBIGUOUS`, winner still in result |
| Winner score < minConfidenceThreshold | `LOW_CONFIDENCE`, `winner: null` |
| Empty contributions | `NO_MATCH`, `winner: null` |
| Invalid contribution (fails validate) | Skipped; remaining valid contributions ranked |
| Provider throws | Skipped; pipeline completes |

All Decision Engine tests assert `decisionMetadata.policyVersion === policy.policyVersion`.

### Analyzer integration tests (`__tests__/widgetAnalyzer.test.ts`)

| Scenario | Expected |
|---|---|
| TOGGLE evidence | `status: 'CLASSIFIED'`, `widgetType: 'checkbox'` or `'switch'` |
| RICH TEXT evidence | `status: 'CLASSIFIED'`, `widgetType: 'rich-text'` |
| No matching evidence | `status: 'NO_MATCH'` |
| Provider throws on one type | Other types still classified |
| `allContributions` length | Equals number of non-null, valid contributions |

### Determinism tests

```typescript
it('produces identical WidgetDecisionResult for identical WidgetEvidence', () => {
  const evidence = buildWidgetEvidence(fixtureRecorderEvent);
  const a = analyzeWidget(evidence);
  const b = analyzeWidget(evidence);
  expect(a).toEqual(b);
});
```

This is the living enforcement of ADR-001 Law 5.

### recorderParser integration tests

Confirm that after `parseRecorderEvent()` for a recorded toggle element:
- `locator.widgetEvidence` is populated
- `locator.widgetModel.widgetType` equals `'checkbox'` or `'switch'`
- `locator.widgetModel.modelVersion === 1`
- `locator.widgetModel.allContributions.length >= 1`

For a recorded element with no matching widget type:
- `locator.widgetEvidence` is populated
- `locator.widgetModel` is `undefined`

---

## LocatorRecord additions (`src/data/types.ts`)

```typescript
import type { WidgetEvidence } from '../widget/types/widgetEvidence';
import type { WidgetModel }    from '../widget/types/widgetModel';

export interface Locator {
  // ... existing fields unchanged ...

  // Phase 2B additions — both optional; pre-Phase-2B locators require no migration
  widgetEvidence?: WidgetEvidence | null;
  widgetModel?:    WidgetModel    | null;
}
```

---

## Future Provider Roadmap (out of scope for Phase 2B)

| Provider | Trigger evidence |
|---|---|
| `ComboboxProvider` | `role=combobox`, PrimeNG p-dropdown, Material mat-select, Ant ant-select |
| `DatePickerProvider` | `type=date`, PrimeNG p-calendar, Material mat-datepicker |
| `TreeProvider` | `role=tree`, `role=treeitem` |
| `GridProvider` | `role=grid`, AG Grid, Material mat-table |
| `DialogProvider` | `role=dialog`, `role=alertdialog` |
| `TabProvider` | `role=tablist`, `role=tab` |

No Phase 2C design decisions are implied. This is a recorded list, not a commitment.

---

## Related Documents

- [ADR-001 — Widget Intelligence Platform](../adr/ADR-001-widget-intelligence-platform.md)
- [Resolver ADR-001 — Provider Architecture](../../resolver/adr/ADR-001-provider-architecture.md)
- Phase 2B Implementation Plan *(to be written after this spec is approved)*
