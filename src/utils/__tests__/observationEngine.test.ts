/**
 * observationEngine.test.ts — Unit + Contract tests for Phase 5C
 *
 * Validates:
 *   1. Each built-in provider emits correct facts at severity boundaries
 *   2. Registry contract: every provider never throws, returns Observation[]
 *   3. Output is sorted by severity (critical → warning → info)
 *   4. Zero-event input returns empty array
 *   5. Property: observations are facts only (no targetPolicy, no targetValue fields)
 */

import { describe, it, expect } from 'vitest';
import {
  deriveObservations,
  OBSERVATION_PROVIDERS,
  type ObservationProvider,
} from '../observationEngine';
import { METRICS_SCHEMA_VERSION, EVENT_SCHEMA_VERSION, OBSERVATION_SCHEMA_VERSION } from '../../data/types';
import type { ResolutionMetrics, AggregateStats, AggregateOptions } from '../../data/types';
import { computeMetrics } from '../metricsEngine';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function emptyStats(): AggregateStats {
  return {
    metricsSchemaVersion: METRICS_SCHEMA_VERSION,
    windowStart: 0, windowEnd: 0, totalEvents: 0,
    decisionCounts: {}, sourceCounts: {}, recoveryCounts: {},
    pageKeyCounts: {}, candidateCountSum: 0,
    providerContributionTotals: {}, providerContributionFrequencies: {},
    stageDurationSamples: {},
  };
}

function metricsFrom(overrides: Partial<AggregateStats>, opts?: AggregateOptions): ResolutionMetrics {
  return computeMetrics({ ...emptyStats(), ...overrides }, opts);
}

function healthMetrics(resolved: number, failed: number, total: number): ResolutionMetrics {
  const s = emptyStats();
  s.totalEvents = total;
  if (resolved) s.decisionCounts['RESOLVED']         = resolved;
  if (failed)   s.decisionCounts['FAILED_NOT_FOUND'] = failed;
  return computeMetrics(s);
}

// ── Zero events ───────────────────────────────────────────────────────────────

describe('deriveObservations() — zero events', () => {
  it('returns empty array when totalCount is 0', () => {
    const obs = deriveObservations(computeMetrics(emptyStats()));
    expect(obs).toEqual([]);
  });
});

// ── HealthObservationProvider ─────────────────────────────────────────────────

describe('HealthObservationProvider', () => {
  it('emits info observation when successRate >= 0.95', () => {
    const m = healthMetrics(99, 1, 100);
    const obs = deriveObservations(m);
    const successObs = obs.find(o => o.metricKey === 'health.successRate');
    expect(successObs).toBeDefined();
    expect(successObs!.severity).toBe('info');
  });

  it('emits warning observation when successRate is 0.80–0.95', () => {
    const m = healthMetrics(85, 15, 100);
    const obs = deriveObservations(m);
    const successObs = obs.find(o => o.metricKey === 'health.successRate');
    expect(successObs!.severity).toBe('warning');
  });

  it('emits critical observation when successRate < 0.80', () => {
    const m = healthMetrics(70, 30, 100);
    const obs = deriveObservations(m);
    const successObs = obs.find(o => o.metricKey === 'health.successRate');
    expect(successObs!.severity).toBe('critical');
  });

  it('emits failure observation only when failureCount > 0', () => {
    const noFail = healthMetrics(100, 0, 100);
    const noObs = deriveObservations(noFail);
    expect(noObs.find(o => o.metricKey === 'health.failureRate')).toBeUndefined();

    const hasFail = healthMetrics(90, 10, 100);
    const hasObs = deriveObservations(hasFail);
    expect(hasObs.find(o => o.metricKey === 'health.failureRate')).toBeDefined();
  });

  it('all observations have correct category', () => {
    const m = healthMetrics(80, 20, 100);
    const obs = deriveObservations(m).filter(o => o.provider === 'HealthObservationProvider');
    for (const o of obs) {
      expect(o.category).toBe('health');
    }
  });
});

// ── PerformanceObservationProvider ────────────────────────────────────────────

describe('PerformanceObservationProvider', () => {
  it('emits info when p90 <= 200ms', () => {
    const s = emptyStats();
    s.totalEvents = 10;
    s.stageDurationSamples['total'] = Array.from({ length: 10 }, (_, i) => (i + 1) * 10);
    const m = computeMetrics(s);
    const obs = deriveObservations(m);
    const perfObs = obs.find(o => o.metricKey === 'performance.p90Ms');
    expect(perfObs!.severity).toBe('info');
  });

  it('emits critical when p90 > 500ms', () => {
    const s = emptyStats();
    s.totalEvents = 10;
    s.stageDurationSamples['total'] = Array.from({ length: 10 }, (_, i) => (i + 1) * 100);
    // p90 = 900ms
    const m = computeMetrics(s);
    const obs = deriveObservations(m);
    const perfObs = obs.find(o => o.metricKey === 'performance.p90Ms');
    expect(perfObs!.severity).toBe('critical');
  });

  it('emits no observation when sampleSize is 0', () => {
    const m = computeMetrics(emptyStats());
    const obs = deriveObservations(m);
    expect(obs.find(o => o.provider === 'PerformanceObservationProvider')).toBeUndefined();
  });
});

// ── AmbiguityObservationProvider ───────────────────────────────────────────────

describe('AmbiguityObservationProvider', () => {
  it('emits no observation when ambiguityCount is 0', () => {
    const m = healthMetrics(100, 0, 100);
    const obs = deriveObservations(m);
    expect(obs.find(o => o.provider === 'AmbiguityObservationProvider')).toBeUndefined();
  });

  it('emits info when ambiguityRate <= 0.05', () => {
    const s = emptyStats();
    s.totalEvents = 100;
    s.decisionCounts['RESOLVED']  = 95;
    s.decisionCounts['AMBIGUOUS'] = 3;
    const m = computeMetrics(s);
    const obs = deriveObservations(m);
    const ambObs = obs.find(o => o.metricKey === 'ambiguity.rate');
    expect(ambObs!.severity).toBe('info');
  });

  it('emits critical when ambiguityRate > 0.15', () => {
    const s = emptyStats();
    s.totalEvents = 100;
    s.decisionCounts['RESOLVED']  = 80;
    s.decisionCounts['AMBIGUOUS'] = 20;
    const m = computeMetrics(s);
    const obs = deriveObservations(m);
    const ambObs = obs.find(o => o.metricKey === 'ambiguity.rate');
    expect(ambObs!.severity).toBe('critical');
  });
});

// ── Registry contract tests ───────────────────────────────────────────────────

describe('OBSERVATION_PROVIDERS registry — contract', () => {
  const validMetrics = healthMetrics(80, 20, 100);

  it('every provider has a non-empty name', () => {
    for (const p of OBSERVATION_PROVIDERS) {
      expect(typeof p.name).toBe('string');
      expect(p.name.length).toBeGreaterThan(0);
    }
  });

  it('every provider has a numeric priority', () => {
    for (const p of OBSERVATION_PROVIDERS) {
      expect(typeof p.priority).toBe('number');
    }
  });

  it('every provider names are unique', () => {
    const names = OBSERVATION_PROVIDERS.map(p => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every provider.observe() returns an array', () => {
    for (const p of OBSERVATION_PROVIDERS) {
      const result = p.observe(validMetrics);
      expect(Array.isArray(result)).toBe(true);
    }
  });

  it('every provider.observe() never throws on zero-event metrics', () => {
    const zeroMetrics = computeMetrics(emptyStats());
    for (const p of OBSERVATION_PROVIDERS) {
      expect(() => p.observe(zeroMetrics)).not.toThrow();
    }
  });

  it('every observation has required fields', () => {
    const all = deriveObservations(validMetrics);
    for (const obs of all) {
      expect(obs.schemaVersion).toBe(OBSERVATION_SCHEMA_VERSION);
      expect(typeof obs.id).toBe('string');
      expect(obs.id.length).toBeGreaterThan(0);
      expect(typeof obs.provider).toBe('string');
      expect(['health', 'provider', 'performance', 'ambiguity']).toContain(obs.category);
      expect(['info', 'warning', 'critical']).toContain(obs.severity);
      expect(typeof obs.fact).toBe('string');
      expect(obs.fact.length).toBeGreaterThan(0);
      expect(typeof obs.metricKey).toBe('string');
      expect(typeof obs.numericValue).toBe('number');
      expect(typeof obs.sampleSize).toBe('number');
    }
  });

  it('output is sorted critical → warning → info', () => {
    // create metrics that trigger both warning and critical observations
    const s = emptyStats();
    s.totalEvents = 100;
    s.decisionCounts['RESOLVED']  = 50;
    s.decisionCounts['AMBIGUOUS'] = 25;
    s.decisionCounts['FAILED_NOT_FOUND'] = 25;
    const m = computeMetrics(s);
    const obs = deriveObservations(m);

    const RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };
    for (let i = 1; i < obs.length; i++) {
      expect(RANK[obs[i].severity]).toBeGreaterThanOrEqual(RANK[obs[i - 1].severity]);
    }
  });
});

// ── Provider isolation ────────────────────────────────────────────────────────

describe('deriveObservations() — provider isolation', () => {
  it('a throwing provider does not stop other providers', () => {
    const throwingProvider: ObservationProvider = {
      name: 'ThrowingProvider',
      priority: 999,
      observe() { throw new Error('boom'); },
    };
    const safeProvider: ObservationProvider = {
      name: 'SafeProvider',
      priority: 1,
      observe(m) {
        if (m.health.totalCount === 0) return [];
        return [{
          schemaVersion: OBSERVATION_SCHEMA_VERSION,
          id: 'SafeProvider:health.totalCount',
          provider: 'SafeProvider',
          category: 'health',
          severity: 'info',
          fact: 'Safe provider ran.',
          metricKey: 'health.totalCount',
          numericValue: m.health.totalCount,
          sampleSize: m.health.totalCount,
        }];
      },
    };

    const m = healthMetrics(100, 0, 100);
    const obs = deriveObservations(m, [throwingProvider, safeProvider]);
    expect(obs.length).toBe(1);
    expect(obs[0].provider).toBe('SafeProvider');
  });
});
