/**
 * recommendationEngine.ts — Phase 5C: Recommendation Engine
 *
 * The RecommendationEngine derives Recommendations from Observation[].
 * It follows the same registry pattern as every other extensible subsystem.
 *
 * Architecture invariants:
 *   - RecommendationEngine consumes Observation[], never ResolutionMetrics directly.
 *     Metrics → Observations → Recommendations: no shortcutting this chain.
 *   - Every Recommendation must reference at least one Observation via observationIds.
 *     This enforces explainability: "Why was this recommended?" always has an answer.
 *   - Recommendations are OPINIONS. They state what to consider, never what was true.
 *   - Recommendations are NEVER applied automatically. Phase 6 (Adaptive Policies)
 *     introduces a human-approval gate before any recommendation becomes a policy.
 *   - No filesystem access. No I/O. Pure function.
 *
 * Memory boundary:
 *   Observation[]
 *       ↓  [pure computation — last stage of the Intelligence Platform]
 *   Recommendation[]
 */

import type {
  Observation,
  Recommendation,
  ObservationSeverity,
} from '../data/types';
import { RECOMMENDATION_SCHEMA_VERSION } from '../data/types';

// ── RecommendationProvider contract ───────────────────────────────────────────
// Consumes Observation[] only. Must never read ResolutionMetrics directly.

export interface RecommendationProvider {
  name:     string;
  priority: number;
  /** Returns opinions derived from observations. Must never throw. */
  recommend(observations: Observation[]): Recommendation[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _rec(
  provider: string,
  actionKey: string,
  observationIds: string[],
  impact: 'low' | 'medium' | 'high',
  suggestion: string,
  rationale: string,
  targetPolicy?: string,
  targetValue?: number | string,
): Recommendation {
  return {
    schemaVersion:  RECOMMENDATION_SCHEMA_VERSION,
    id:             `${provider}:${actionKey}`,
    provider,
    observationIds,
    suggestion,
    rationale,
    impact,
    targetPolicy,
    targetValue,
  };
}

function _obs(observations: Observation[], metricKeyPrefix: string): Observation[] {
  return observations.filter(o => o.metricKey.startsWith(metricKeyPrefix));
}

function _bySeverity(observations: Observation[], sev: ObservationSeverity): Observation[] {
  return observations.filter(o => o.severity === sev);
}

// ── PolicyRecommendationProvider ───────────────────────────────────────────────
// Recommends DecisionPolicy adjustments based on health and ambiguity observations.

const PolicyRecommendationProvider: RecommendationProvider = {
  name:     'PolicyRecommendationProvider',
  priority: 100,
  recommend(observations: Observation[]): Recommendation[] {
    const recs: Recommendation[] = [];

    // High failure rate → suggest lowering winnerThreshold to allow more resolutions
    const criticalHealth = _bySeverity(_obs(observations, 'health.failureRate'), 'critical');
    if (criticalHealth.length > 0) {
      recs.push(_rec(
        'PolicyRecommendationProvider', 'lower-winner-threshold',
        criticalHealth.map(o => o.id),
        'high',
        'Consider lowering DecisionPolicy.winnerThreshold from 70 to 60.',
        'High failure rate suggests the winner threshold is too strict for current selector quality. ' +
        'Lowering it allows more candidates to be accepted while still requiring meaningful confidence.',
        'DecisionPolicy.winnerThreshold',
        60,
      ));
    }

    // High ambiguity rate → suggest lowering ambiguityMargin to make decisions more decisive
    const criticalAmbiguity = _bySeverity(_obs(observations, 'ambiguity.rate'), 'critical');
    if (criticalAmbiguity.length > 0) {
      recs.push(_rec(
        'PolicyRecommendationProvider', 'lower-ambiguity-margin',
        criticalAmbiguity.map(o => o.id),
        'medium',
        'Consider lowering DecisionPolicy.ambiguityMargin from 10 to 6.',
        'High ambiguity rate means candidates frequently cluster within the ambiguity band. ' +
        'A tighter margin forces the engine to escalate to recovery earlier, ' +
        'which is preferable to false-positive resolutions.',
        'DecisionPolicy.ambiguityMargin',
        6,
      ));
    }

    // Warning ambiguity → softer suggestion
    const warningAmbiguity = _bySeverity(_obs(observations, 'ambiguity.rate'), 'warning');
    if (warningAmbiguity.length > 0 && criticalAmbiguity.length === 0) {
      recs.push(_rec(
        'PolicyRecommendationProvider', 'monitor-ambiguity-margin',
        warningAmbiguity.map(o => o.id),
        'low',
        'Monitor ambiguity rate before adjusting DecisionPolicy.ambiguityMargin.',
        'Ambiguity rate is elevated but not critical. Collect more telemetry before changing policy.',
        'DecisionPolicy.ambiguityMargin',
      ));
    }

    return recs;
  },
};

// ── ProviderRecommendationProvider ─────────────────────────────────────────────
// Recommends ScorePolicy adjustments based on provider effectiveness observations.

const ProviderRecommendationProvider: RecommendationProvider = {
  name:     'ProviderRecommendationProvider',
  priority: 80,
  recommend(observations: Observation[]): Recommendation[] {
    const recs: Recommendation[] = [];

    // Providers with low contribution frequency are candidates for weight reconsideration
    const lowFreqObs = observations.filter(
      o => o.category === 'provider' && o.severity === 'warning' && o.numericValue < 0.05,
    );

    for (const obs of lowFreqObs) {
      // Extract provider name from metricKey: "provider.ARIAProvider.frequency"
      const providerName = obs.metricKey.split('.')[1] ?? obs.metricKey;
      recs.push(_rec(
        'ProviderRecommendationProvider', `review-${providerName}-weight`,
        [obs.id],
        'low',
        `Review ScorePolicy weight for ${providerName} — it contributes to fewer than 5% of steps.`,
        `${providerName} has low contribution frequency (${(obs.numericValue * 100).toFixed(1)}%). ` +
        'This may indicate the signal is rarely present in the target application, ' +
        'or that its current weight does not reflect its practical discriminating power.',
        `ScorePolicy.${providerName}`,
      ));
    }

    return recs;
  },
};

// ── PerformanceRecommendationProvider ─────────────────────────────────────────
// Recommends recovery strategy or selector improvements based on latency observations.

const PerformanceRecommendationProvider: RecommendationProvider = {
  name:     'PerformanceRecommendationProvider',
  priority: 60,
  recommend(observations: Observation[]): Recommendation[] {
    const recs: Recommendation[] = [];

    const criticalPerf = _bySeverity(_obs(observations, 'performance.p90Ms'), 'critical');
    if (criticalPerf.length > 0) {
      recs.push(_rec(
        'PerformanceRecommendationProvider', 'reduce-recovery-retry-wait',
        criticalPerf.map(o => o.id),
        'medium',
        'Consider reducing PipelineRetryStrategy wait time from 600ms to 300ms.',
        'p90 resolution time is critically high. The 600ms stabilisation wait in PipelineRetryStrategy ' +
        'is a significant contributor when recovery fires frequently. ' +
        'Halving it reduces tail latency at the cost of slightly less DOM stability tolerance.',
        'PipelineRetryStrategy.waitMs',
        300,
      ));
    }

    const tailObs = _obs(observations, 'performance.tailLatency');
    if (tailObs.length > 0) {
      recs.push(_rec(
        'PerformanceRecommendationProvider', 'investigate-tail-outliers',
        tailObs.map(o => o.id),
        'low',
        'Investigate which pageKeys or stepIds produce tail latency outliers.',
        'Significant p99 vs p90 spread suggests a small subset of steps drives extreme latency. ' +
        'Filter AggregateStats by pageKey to identify the source before adjusting global policy.',
      ));
    }

    return recs;
  },
};

// ── RECOMMENDATION_PROVIDERS registry ─────────────────────────────────────────
// Add new providers here. Priority controls evaluation order (highest first).
// To add a new recommendation domain: implement RecommendationProvider, add here.

export const RECOMMENDATION_PROVIDERS: RecommendationProvider[] = [
  PolicyRecommendationProvider,      // 100
  ProviderRecommendationProvider,    //  80
  PerformanceRecommendationProvider, //  60
];

// ── deriveRecommendations() ────────────────────────────────────────────────────
// Public API — pure function.
// Runs all registered providers, isolates failures, enforces observationId contract,
// returns sorted Recommendation[].

export function deriveRecommendations(
  observations: Observation[],
  providers: RecommendationProvider[] = RECOMMENDATION_PROVIDERS,
): Recommendation[] {
  const sorted = providers.slice().sort((a, b) => b.priority - a.priority);
  const all: Recommendation[] = [];

  for (const provider of sorted) {
    try {
      const results = provider.recommend(observations);
      for (const rec of results) {
        // Architecture Law: every recommendation must reference at least one observation
        if (rec.observationIds.length === 0) {
          console.warn(
            `[RecommendationEngine] ${provider.name} emitted recommendation "${rec.id}" ` +
            'with no observationIds — dropped.',
          );
          continue;
        }
        all.push(rec);
      }
    } catch (e) {
      // Provider failure is isolated — never stops the pipeline
      console.warn(`[RecommendationEngine] ${provider.name} threw:`, (e as Error).message);
    }
  }

  // Sort by impact (high → medium → low)
  const IMPACT_RANK: Record<'low' | 'medium' | 'high', number> = { high: 0, medium: 1, low: 2 };
  return all.sort((a, b) => IMPACT_RANK[a.impact] - IMPACT_RANK[b.impact]);
}
