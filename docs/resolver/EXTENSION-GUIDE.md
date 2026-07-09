# Element Resolution Platform — Extension Guide

> How to extend any provider registry without modifying core logic.  
> Every extension type follows the same four steps: implement, register, test, document.

---

## Overview

The platform is extended by adding providers to registries. Core logic never changes.

| What you want to add | Registry | File |
|---|---|---|
| New signal source (recording) | `SIGNAL_PROVIDERS` | `recorder-extension/content_script.js` |
| New candidate selector strategy | `CANDIDATE_PROVIDERS` | `src/utils/candidateCollector.ts` |
| New scoring dimension | `SCORING_PROVIDERS` | `src/utils/evidenceEvaluator.ts` |
| New recovery strategy | `RECOVERY_STRATEGIES` | `src/utils/recoveryStrategies.ts` |
| New observation domain | `OBSERVATION_PROVIDERS` | `src/utils/observationEngine.ts` |
| New recommendation domain | `RECOMMENDATION_PROVIDERS` | `src/utils/recommendationEngine.ts` |

See `EXTENSION-CHECKLIST.md` for the mandatory checklist for each type.

---

## Adding a Signal Provider

Signal Providers run in the browser during recording. They collect evidence about an element from the live DOM.

**Contract**:
```typescript
interface SignalProvider {
  name:     string;   // unique, descriptive, e.g. 'DataTestId'
  priority: number;   // higher = runs first
  collect(ctx: SignalCtx): SignalEntry[];
}
// ctx = { element, tagName, document, window, isShadow, parent }
// Must never throw — failures are caught by the collector
// Must use only standard DOM APIs (no browser-extension-only APIs)
// Must return [] for elements where the signal is not applicable
```

**Example — `data-testid` provider**:
```javascript
const DataTestIdProvider = {
  name: 'DataTestId',
  priority: 95,  // between ARIA (100) and Image (80)
  collect(ctx) {
    const val = ctx.element.getAttribute('data-testid');
    if (!val) return [];
    return [{ name: 'dataTestId', value: val, confidence: 0.95 }];
  },
};
```

**Registration** (in `SIGNAL_PROVIDERS` array):
```javascript
const SIGNAL_PROVIDERS = [
  ARIAProvider,
  DataTestIdProvider,  // ← add here, ordered by priority descending
  ImageProvider,
  ...
];
```

**Impact on telemetry**: No schema version bump required. New signals are stored in `locators.json` under the existing `SignalMap` extensible structure.

---

## Adding a Candidate Provider

Candidate Providers generate plausible selectors from recorded signals. They run during test execution (pure function — no DOM access).

**Contract**:
```typescript
interface CandidateProvider {
  name:     string;
  priority: number;
  collect(ctx: ResolverContext): Candidate[];
}
// ctx = { primarySelector, selectorType, signals, pageKey, eventType }
// Must never throw
// Must return [] if no candidates can be generated from ctx
// Must NOT make live DOM queries — ctx contains only recorded data
```

**Example — `data-testid` candidate provider**:
```typescript
const DataTestIdCandidateProvider: CandidateProvider = {
  name: 'DataTestId',
  priority: 90,
  collect(ctx: ResolverContext): Candidate[] {
    const testId = ctx.signals?.dataTestId?.value;
    if (!testId) return [];
    return [{
      selector: `[data-testid="${testId}"]`,
      source:   'DataTestId',
      score:    0,
      evidence: [],
    }];
  },
};
```

**Registration** (in `CANDIDATE_PROVIDERS` array in `candidateCollector.ts`):
```typescript
export const CANDIDATE_PROVIDERS: CandidateProvider[] = [
  CSSCandidateProvider,
  ARIACandidateProvider,
  DataTestIdCandidateProvider,  // ← add here
  TextCandidateProvider,
];
```

**Impact on telemetry**: No schema version bump required. New sources appear in `winnerSource` field automatically.

---

## Adding a Scoring Provider

Scoring Providers evaluate a candidate against recorded signals and return additive score contributions. They are pure functions.

**Contract**:
```typescript
interface ScoringProvider {
  name:     string;
  priority: number;
  evaluate(candidate: Candidate, ctx: ResolverContext, policy: ScorePolicy): ScoreContribution[];
}
// Returns ScoreContribution[] — additive contributions, not absolute scores
// Weights come from ScorePolicy, not from the provider
// Must never throw
// Must never mutate candidate
```

**Example — `data-testid` scoring provider**:
```typescript
const DataTestIdScoringProvider: ScoringProvider = {
  name: 'DataTestId',
  priority: 90,
  evaluate(candidate, ctx, policy): ScoreContribution[] {
    const recorded = ctx.signals?.dataTestId?.value;
    if (!recorded) return [];
    if (!candidate.selector.includes(`data-testid="${recorded}"`)) return [];
    return [{
      provider:     'DataTestId',
      contribution: policy.dataTestIdExact ?? 35,  // new ScorePolicy field
      reason:       `data-testid exact match: "${recorded}"`,
    }];
  },
};
```

**Adding to ScorePolicy** (in `types.ts` if a new weight is needed):
```typescript
interface ScorePolicy {
  // existing fields...
  dataTestIdExact?: number;  // default 35
}
```

**Registration** (in `SCORING_PROVIDERS` in `evidenceEvaluator.ts`):
```typescript
export const SCORING_PROVIDERS: ScoringProvider[] = [
  ARIAScoringProvider,
  DataTestIdScoringProvider,  // ← add here
  TextScoringProvider,
  ...
];
```

**Impact on telemetry**: `providerContributions` in `ResolutionEvent` will start containing `DataTestId` entries. No schema version bump required.

---

## Adding a Recovery Strategy

Recovery Strategies attempt to resolve an element when the primary pipeline returns a non-RESOLVED outcome. They have DOM access and may be async.

**Contract**:
```typescript
interface RecoveryStrategy {
  name:     string;
  priority: number;
  canHandle(decision: DecisionResult, ctx: CoordinatorContext): boolean;
  recover(decision: DecisionResult, ctx: CoordinatorContext): Promise<RecoveryResult>;
}
// canHandle() is synchronous and must be cheap — called before every recovery attempt
// recover() may use ctx.page (Playwright) — it IS the DOM access boundary
// recover() must never throw — failures are caught by ResolutionCoordinator
// recover() must return { recovered: false } rather than throwing on failure
```

**Example — visibility recovery**:
```typescript
const VisibilityRecoveryStrategy: RecoveryStrategy = {
  name:     'VisibilityRecovery',
  priority: 50,  // lower than PipelineRetry (100) and Healing (80)
  canHandle(decision, ctx) {
    // Only attempt when we have candidates but none passed scoring
    return decision.status === 'NEEDS_HEALING' && (decision.alternatives?.length ?? 0) > 0;
  },
  async recover(decision, ctx): Promise<RecoveryResult> {
    // Scroll each alternative into view and retry click
    for (const alt of decision.alternatives ?? []) {
      try {
        const locator = ctx.page.locator(alt.selector);
        await locator.scrollIntoViewIfNeeded({ timeout: 2000 });
        await locator.waitFor({ state: 'visible', timeout: 2000 });
        return { recovered: true, locator, strategy: this.name, explanation: `Scrolled into view: ${alt.selector}` };
      } catch { /* try next */ }
    }
    return { recovered: false, strategy: this.name, explanation: 'No alternative visible after scroll' };
  },
};
```

**Registration** (in `RECOVERY_STRATEGIES` in `recoveryStrategies.ts`):
```typescript
export const RECOVERY_STRATEGIES: RecoveryStrategy[] = [
  PipelineRetryStrategy,       // 100
  HealingStrategy,             // 80
  VisibilityRecoveryStrategy,  // 50 ← add here, in priority order
];
```

---

## Adding an Observation Provider

Observation Providers derive facts from `ResolutionMetrics`. They are pure functions with no I/O.

**Contract**:
```typescript
interface ObservationProvider {
  name:     string;
  priority: number;
  observe(metrics: ResolutionMetrics): Observation[];
}
// Must return facts only — no suggestions or opinions
// Must never throw
// Every Observation.id must be stable: '<provider>:<metricKey>'
// sampleSize must be populated for statistical trustworthiness
```

**Example — legacy rate observer**:
```typescript
const LegacyRateObservationProvider: ObservationProvider = {
  name:     'LegacyRateObservationProvider',
  priority: 35,  // lowest in current registry
  observe(metrics: ResolutionMetrics): Observation[] {
    if (metrics.health.legacyCount === 0) return [];
    const sev: ObservationSeverity = metrics.health.legacyRate > 0.5 ? 'warning' : 'info';
    return [{
      schemaVersion: OBSERVATION_SCHEMA_VERSION,
      id:            'LegacyRateObservationProvider:health.legacyRate',
      provider:      'LegacyRateObservationProvider',
      category:      'health',
      severity:      sev,
      fact:          `Resolver feature flag is off for ${(metrics.health.legacyRate * 100).toFixed(1)}% of steps.`,
      metricKey:     'health.legacyRate',
      numericValue:  metrics.health.legacyRate,
      sampleSize:    metrics.health.totalCount,
    }];
  },
};
```

**Registration** (in `OBSERVATION_PROVIDERS` in `observationEngine.ts`):
```typescript
export const OBSERVATION_PROVIDERS: ObservationProvider[] = [
  HealthObservationProvider,          // 100
  ProviderObservationProvider,        // 80
  PerformanceObservationProvider,     // 60
  AmbiguityObservationProvider,       // 40
  LegacyRateObservationProvider,      // 35 ← add here
];
```

---

## Adding a Recommendation Provider

Recommendation Providers consume `Observation[]` and return opinions. They must never read `ResolutionMetrics` directly.

**Contract**:
```typescript
interface RecommendationProvider {
  name:     string;
  priority: number;
  recommend(observations: Observation[]): Recommendation[];
}
// Must consume Observation[] only — never ResolutionMetrics
// Every Recommendation.observationIds must be non-empty
//   → recommendations with empty observationIds are dropped at runtime
// Must never throw
```

**Example — legacy rate recommendation**:
```typescript
const LegacyRateRecommendationProvider: RecommendationProvider = {
  name:     'LegacyRateRecommendationProvider',
  priority: 50,
  recommend(observations: Observation[]): Recommendation[] {
    const legacyObs = observations.filter(o => o.metricKey === 'health.legacyRate' && o.severity === 'warning');
    if (legacyObs.length === 0) return [];
    return [{
      schemaVersion:  RECOMMENDATION_SCHEMA_VERSION,
      id:             'LegacyRateRecommendationProvider:enable-resolver',
      provider:       'LegacyRateRecommendationProvider',
      observationIds: legacyObs.map(o => o.id),
      suggestion:     'Consider enabling resolverEnabled for more test runs.',
      rationale:      'High legacy rate means most steps bypass the resolver pipeline and gain no telemetry.',
      impact:         'medium',
      targetPolicy:   'FeatureFlags.resolverEnabled',
      targetValue:    true,
    }];
  },
};
```

**Registration** (in `RECOMMENDATION_PROVIDERS` in `recommendationEngine.ts`):
```typescript
export const RECOMMENDATION_PROVIDERS: RecommendationProvider[] = [
  PolicyRecommendationProvider,             // 100
  ProviderRecommendationProvider,           // 80
  PerformanceRecommendationProvider,        // 60
  LegacyRateRecommendationProvider,         // 50 ← add here
];
```
