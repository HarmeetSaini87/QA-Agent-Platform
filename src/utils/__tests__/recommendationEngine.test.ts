/**
 * recommendationEngine.test.ts — Unit + Contract + Property tests for Phase 5C
 *
 * Validates:
 *   1. RecommendationEngine drops recs with empty observationIds (Architecture Law 14)
 *   2. Every built-in provider emits correct suggestions at triggering observations
 *   3. Registry contract: every provider never throws, returns Recommendation[]
 *   4. Output sorted by impact (high → medium → low)
 *   5. Property: every emitted recommendation traces to at least one observation
 */

import { describe, it, expect } from 'vitest';
import {
  deriveRecommendations,
  RECOMMENDATION_PROVIDERS,
  type RecommendationProvider,
} from '../recommendationEngine';
import { RECOMMENDATION_SCHEMA_VERSION, OBSERVATION_SCHEMA_VERSION } from '../../data/types';
import type { Observation } from '../../data/types';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function obs(
  id: string,
  metricKey: string,
  severity: 'info' | 'warning' | 'critical',
  category: 'health' | 'provider' | 'performance' | 'ambiguity' = 'health',
  numericValue = 0,
): Observation {
  return {
    schemaVersion: OBSERVATION_SCHEMA_VERSION,
    id,
    provider: 'TestProvider',
    category,
    severity,
    fact: `Fact about ${metricKey}`,
    metricKey,
    numericValue,
    sampleSize: 100,
  };
}

// ── Architecture Law 14: empty observationIds are dropped ─────────────────────

describe('deriveRecommendations() — Architecture Law 14', () => {
  it('drops recommendations with empty observationIds', () => {
    const badProvider: RecommendationProvider = {
      name: 'BadProvider',
      priority: 999,
      recommend() {
        return [{
          schemaVersion:  RECOMMENDATION_SCHEMA_VERSION,
          id:             'BadProvider:no-obs',
          provider:       'BadProvider',
          observationIds: [],   // ← violates Law 14
          suggestion:     'Do something',
          rationale:      'Because',
          impact:         'high',
        }];
      },
    };
    const recs = deriveRecommendations([], [badProvider]);
    expect(recs).toHaveLength(0);
  });

  it('keeps recommendations with at least one observationId', () => {
    const goodProvider: RecommendationProvider = {
      name: 'GoodProvider',
      priority: 999,
      recommend(observations) {
        if (observations.length === 0) return [];
        return [{
          schemaVersion:  RECOMMENDATION_SCHEMA_VERSION,
          id:             'GoodProvider:action',
          provider:       'GoodProvider',
          observationIds: [observations[0].id],
          suggestion:     'Consider X',
          rationale:      'Because observation says so',
          impact:         'medium',
        }];
      },
    };
    const observations = [obs('health:1', 'health.failureRate', 'critical')];
    const recs = deriveRecommendations(observations, [goodProvider]);
    expect(recs).toHaveLength(1);
    expect(recs[0].observationIds).toHaveLength(1);
  });
});

// ── PolicyRecommendationProvider ───────────────────────────────────────────────

describe('PolicyRecommendationProvider', () => {
  it('recommends lowering winnerThreshold when failure rate is critical', () => {
    const criticalFailure = obs(
      'HealthObservationProvider:health.failureRate',
      'health.failureRate', 'critical',
    );
    const recs = deriveRecommendations([criticalFailure]);
    const rec = recs.find(r => r.id.includes('lower-winner-threshold'));
    expect(rec).toBeDefined();
    expect(rec!.impact).toBe('high');
    expect(rec!.targetPolicy).toBe('DecisionPolicy.winnerThreshold');
    expect(rec!.observationIds).toContain(criticalFailure.id);
  });

  it('recommends lowering ambiguityMargin when ambiguity rate is critical', () => {
    const criticalAmbiguity = obs(
      'AmbiguityObservationProvider:ambiguity.rate',
      'ambiguity.rate', 'critical', 'ambiguity',
    );
    const recs = deriveRecommendations([criticalAmbiguity]);
    const rec = recs.find(r => r.id.includes('lower-ambiguity-margin'));
    expect(rec).toBeDefined();
    expect(rec!.impact).toBe('medium');
    expect(rec!.targetPolicy).toBe('DecisionPolicy.ambiguityMargin');
  });

  it('emits monitor (not lower) recommendation for warning ambiguity', () => {
    const warningAmbiguity = obs(
      'AmbiguityObservationProvider:ambiguity.rate',
      'ambiguity.rate', 'warning', 'ambiguity',
    );
    const recs = deriveRecommendations([warningAmbiguity]);
    const lower = recs.find(r => r.id.includes('lower-ambiguity-margin'));
    const monitor = recs.find(r => r.id.includes('monitor-ambiguity-margin'));
    expect(lower).toBeUndefined();
    expect(monitor).toBeDefined();
    expect(monitor!.impact).toBe('low');
  });

  it('does not emit ambiguity recommendations when observations are only info', () => {
    const infoAmbiguity = obs(
      'AmbiguityObservationProvider:ambiguity.rate',
      'ambiguity.rate', 'info', 'ambiguity',
    );
    const recs = deriveRecommendations([infoAmbiguity]);
    const ambRecs = recs.filter(r => r.provider === 'PolicyRecommendationProvider' &&
      r.id.includes('ambiguity'));
    expect(ambRecs).toHaveLength(0);
  });
});

// ── ProviderRecommendationProvider ────────────────────────────────────────────

describe('ProviderRecommendationProvider', () => {
  it('recommends reviewing low-frequency providers', () => {
    const lowFreq = obs(
      'ProviderObservationProvider:provider.ARIAProvider.frequency',
      'provider.ARIAProvider.frequency', 'warning', 'provider', 0.02,
    );
    const recs = deriveRecommendations([lowFreq]);
    const rec = recs.find(r => r.provider === 'ProviderRecommendationProvider');
    expect(rec).toBeDefined();
    expect(rec!.observationIds).toContain(lowFreq.id);
    expect(rec!.impact).toBe('low');
  });

  it('does not recommend for high-frequency providers', () => {
    const highFreq = obs(
      'ProviderObservationProvider:provider.ARIA.frequency',
      'provider.ARIA.frequency', 'info', 'provider', 0.80,
    );
    const recs = deriveRecommendations([highFreq]);
    const providerRecs = recs.filter(r => r.provider === 'ProviderRecommendationProvider');
    expect(providerRecs).toHaveLength(0);
  });
});

// ── PerformanceRecommendationProvider ─────────────────────────────────────────

describe('PerformanceRecommendationProvider', () => {
  it('recommends reducing retry wait when p90 is critical', () => {
    const criticalPerf = obs(
      'PerformanceObservationProvider:performance.p90Ms',
      'performance.p90Ms', 'critical', 'performance', 850,
    );
    const recs = deriveRecommendations([criticalPerf]);
    const rec = recs.find(r => r.id.includes('reduce-recovery-retry-wait'));
    expect(rec).toBeDefined();
    expect(rec!.impact).toBe('medium');
    expect(rec!.targetPolicy).toBe('PipelineRetryStrategy.waitMs');
    expect(rec!.targetValue).toBe(300);
  });

  it('recommends tail investigation when tail latency obs present', () => {
    const tailObs = obs(
      'PerformanceObservationProvider:performance.tailLatency',
      'performance.tailLatency', 'warning', 'performance', 2000,
    );
    const recs = deriveRecommendations([tailObs]);
    const rec = recs.find(r => r.id.includes('investigate-tail-outliers'));
    expect(rec).toBeDefined();
    expect(rec!.impact).toBe('low');
  });
});

// ── Registry contract tests ───────────────────────────────────────────────────

describe('RECOMMENDATION_PROVIDERS registry — contract', () => {
  it('every provider has a non-empty name', () => {
    for (const p of RECOMMENDATION_PROVIDERS) {
      expect(p.name.length).toBeGreaterThan(0);
    }
  });

  it('every provider has a numeric priority', () => {
    for (const p of RECOMMENDATION_PROVIDERS) {
      expect(typeof p.priority).toBe('number');
    }
  });

  it('provider names are unique', () => {
    const names = RECOMMENDATION_PROVIDERS.map(p => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every provider.recommend() returns an array', () => {
    const observations = [obs('test:1', 'health.failureRate', 'critical')];
    for (const p of RECOMMENDATION_PROVIDERS) {
      const result = p.recommend(observations);
      expect(Array.isArray(result)).toBe(true);
    }
  });

  it('every provider.recommend() never throws', () => {
    for (const p of RECOMMENDATION_PROVIDERS) {
      expect(() => p.recommend([])).not.toThrow();
      expect(() => p.recommend([obs('t:1', 'x', 'critical')])).not.toThrow();
    }
  });

  it('every emitted recommendation has required fields', () => {
    const observations = [
      obs('HealthObservationProvider:health.failureRate', 'health.failureRate', 'critical'),
      obs('AmbiguityObservationProvider:ambiguity.rate', 'ambiguity.rate', 'critical', 'ambiguity', 0.25),
      obs('PerformanceObservationProvider:performance.p90Ms', 'performance.p90Ms', 'critical', 'performance', 900),
    ];
    const recs = deriveRecommendations(observations);
    for (const rec of recs) {
      expect(rec.schemaVersion).toBe(RECOMMENDATION_SCHEMA_VERSION);
      expect(rec.id.length).toBeGreaterThan(0);
      expect(rec.provider.length).toBeGreaterThan(0);
      expect(rec.observationIds.length).toBeGreaterThan(0);
      expect(rec.suggestion.length).toBeGreaterThan(0);
      expect(rec.rationale.length).toBeGreaterThan(0);
      expect(['low', 'medium', 'high']).toContain(rec.impact);
    }
  });
});

// ── Provider isolation ────────────────────────────────────────────────────────

describe('deriveRecommendations() — provider isolation', () => {
  it('a throwing provider does not stop other providers', () => {
    const throwingProvider: RecommendationProvider = {
      name: 'ThrowingProvider',
      priority: 999,
      recommend() { throw new Error('boom'); },
    };
    const safeProvider: RecommendationProvider = {
      name: 'SafeProvider',
      priority: 1,
      recommend(observations) {
        if (observations.length === 0) return [];
        return [{
          schemaVersion:  RECOMMENDATION_SCHEMA_VERSION,
          id:             'SafeProvider:action',
          provider:       'SafeProvider',
          observationIds: [observations[0].id],
          suggestion:     'Consider Y',
          rationale:      'Because',
          impact:         'low',
        }];
      },
    };
    const observations = [obs('x:1', 'x', 'info')];
    const recs = deriveRecommendations(observations, [throwingProvider, safeProvider]);
    expect(recs).toHaveLength(1);
    expect(recs[0].provider).toBe('SafeProvider');
  });
});

// ── Sort order ────────────────────────────────────────────────────────────────

describe('deriveRecommendations() — output sorted high → medium → low', () => {
  it('impact ordering is preserved', () => {
    const allObs = [
      obs('HealthObservationProvider:health.failureRate',         'health.failureRate',   'critical'),
      obs('AmbiguityObservationProvider:ambiguity.rate',          'ambiguity.rate',       'critical', 'ambiguity', 0.25),
      obs('PerformanceObservationProvider:performance.p90Ms',     'performance.p90Ms',    'critical', 'performance', 900),
      obs('PerformanceObservationProvider:performance.tailLatency','performance.tailLatency','warning','performance',2000),
    ];
    const recs = deriveRecommendations(allObs);
    const RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };
    for (let i = 1; i < recs.length; i++) {
      expect(RANK[recs[i].impact]).toBeGreaterThanOrEqual(RANK[recs[i - 1].impact]);
    }
  });
});

// ── Property: traceability ─────────────────────────────────────────────────────

describe('deriveRecommendations() — property: every recommendation cites an observation', () => {
  it('holds for 100 random observation sets', () => {
    const severities: Array<'info' | 'warning' | 'critical'> = ['info', 'warning', 'critical'];
    const categories: Array<'health' | 'provider' | 'performance' | 'ambiguity'> =
      ['health', 'provider', 'performance', 'ambiguity'];
    const metricKeys = [
      'health.failureRate', 'health.successRate', 'ambiguity.rate',
      'performance.p90Ms', 'performance.tailLatency', 'provider.ARIA.frequency',
    ];

    for (let i = 0; i < 100; i++) {
      const n = Math.floor(Math.random() * 5);
      const observations: Observation[] = Array.from({ length: n }, (_, j) => ({
        schemaVersion: OBSERVATION_SCHEMA_VERSION,
        id:            `${j}:${metricKeys[j % metricKeys.length]}`,
        provider:      'RandomProvider',
        category:      categories[j % categories.length],
        severity:      severities[Math.floor(Math.random() * 3)],
        fact:          'Random fact',
        metricKey:     metricKeys[j % metricKeys.length],
        numericValue:  Math.random(),
        sampleSize:    100,
      }));

      const recs = deriveRecommendations(observations);
      for (const rec of recs) {
        expect(rec.observationIds.length).toBeGreaterThan(0);
      }
    }
  });
});
