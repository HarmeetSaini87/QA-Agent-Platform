/**
 * metricsEngine.test.ts — Unit + Property tests for Phase 5B MetricsEngine
 *
 * Validates:
 *   1. Zero-event input produces safe defaults (no NaN, no division by zero)
 *   2. Rates are consistent with counts
 *   3. Percentile calculations are correct at boundary values
 *   4. derivedFromEventSchemaVersion is always stamped
 *   5. No filesystem imports (pure function contract — enforced structurally)
 */

import { describe, it, expect } from 'vitest';
import { computeMetrics } from '../metricsEngine';
import { METRICS_SCHEMA_VERSION, EVENT_SCHEMA_VERSION } from '../../data/types';
import type { AggregateStats, AggregateOptions } from '../../data/types';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function emptyStats(): AggregateStats {
  return {
    metricsSchemaVersion:            METRICS_SCHEMA_VERSION,
    windowStart:                     0,
    windowEnd:                       0,
    totalEvents:                     0,
    decisionCounts:                  {},
    sourceCounts:                    {},
    recoveryCounts:                  {},
    pageKeyCounts:                   {},
    candidateCountSum:               0,
    providerContributionTotals:      {},
    providerContributionFrequencies: {},
    stageDurationSamples:            {},
  };
}

function statsWithHealth(resolved: number, failed: number, ambiguous: number, legacy: number): AggregateStats {
  const total = resolved + failed + ambiguous + legacy;
  const s = emptyStats();
  s.totalEvents = total;
  if (resolved)  s.decisionCounts['RESOLVED']        = resolved;
  if (failed)    s.decisionCounts['FAILED_NOT_FOUND'] = failed;
  if (ambiguous) s.decisionCounts['AMBIGUOUS']        = ambiguous;
  if (legacy)    s.decisionCounts['RESOLVED_LEGACY']  = legacy;
  return s;
}

// ── Zero-event safety ─────────────────────────────────────────────────────────

describe('computeMetrics() — zero events', () => {
  it('returns metricsSchemaVersion and derivedFromEventSchemaVersion', () => {
    const m = computeMetrics(emptyStats());
    expect(m.metricsSchemaVersion).toBe(METRICS_SCHEMA_VERSION);
    expect(m.derivedFromEventSchemaVersion).toBe(EVENT_SCHEMA_VERSION);
  });

  it('produces no NaN values in health metrics', () => {
    const m = computeMetrics(emptyStats());
    const h = m.health;
    for (const key of Object.keys(h) as (keyof typeof h)[]) {
      expect(isNaN(h[key] as number)).toBe(false);
    }
  });

  it('all health rates are 0 at zero events', () => {
    const m = computeMetrics(emptyStats());
    expect(m.health.successRate).toBe(0);
    expect(m.health.failureRate).toBe(0);
    expect(m.health.recoveryRate).toBe(0);
    expect(m.health.legacyRate).toBe(0);
    expect(m.health.healingRate).toBe(0);
    expect(m.health.ambiguityRate ?? 0).toBe(0);
  });

  it('performance metrics are safe at zero samples', () => {
    const m = computeMetrics(emptyStats());
    expect(m.performance.sampleSize).toBe(0);
    expect(m.performance.avgMs).toBe(0);
    expect(m.performance.p50Ms).toBe(0);
    expect(m.performance.p90Ms).toBe(0);
    expect(m.performance.p99Ms).toBe(0);
  });

  it('providers array is empty at zero events', () => {
    const m = computeMetrics(emptyStats());
    expect(m.providers).toEqual([]);
  });
});

// ── Health metrics ─────────────────────────────────────────────────────────────

describe('computeMetrics() — health metrics', () => {
  it('successRate = successCount / totalCount', () => {
    const s = statsWithHealth(90, 10, 0, 0);
    const m = computeMetrics(s);
    expect(m.health.totalCount).toBe(100);
    expect(m.health.successCount).toBe(90);
    expect(m.health.successRate).toBeCloseTo(0.9, 4);
  });

  it('successCount includes both RESOLVED and RESOLVED_VIA_* and RESOLVED_LEGACY', () => {
    const s = emptyStats();
    s.totalEvents = 100;
    s.decisionCounts['RESOLVED']             = 60;
    s.decisionCounts['RESOLVED_VIA_HEALING'] = 20;
    s.decisionCounts['RESOLVED_LEGACY']      = 10;
    s.decisionCounts['FAILED_NOT_FOUND']     = 10;
    const m = computeMetrics(s);
    // successCount = all RESOLVED* = 60 + 20 + 10 = 90
    expect(m.health.successCount).toBe(90);
    expect(m.health.successRate).toBeCloseTo(0.9, 4);
  });

  it('failureRate = failureCount / totalCount', () => {
    const s = statsWithHealth(80, 20, 0, 0);
    const m = computeMetrics(s);
    expect(m.health.failureCount).toBe(20);
    expect(m.health.failureRate).toBeCloseTo(0.2, 4);
  });

  it('all counts sum does not exceed totalCount', () => {
    const s = statsWithHealth(70, 10, 10, 10);
    const m = computeMetrics(s);
    const sumOfCounts =
      m.health.successCount + m.health.failureCount + m.ambiguity.ambiguityCount;
    expect(sumOfCounts).toBeLessThanOrEqual(m.health.totalCount);
  });
});

// ── Ambiguity metrics ─────────────────────────────────────────────────────────

describe('computeMetrics() — ambiguity metrics', () => {
  it('ambiguityRate = ambiguityCount / totalCount', () => {
    const s = statsWithHealth(80, 10, 10, 0);
    const m = computeMetrics(s);
    expect(m.ambiguity.ambiguityCount).toBe(10);
    expect(m.ambiguity.ambiguityRate).toBeCloseTo(0.1, 4);
  });

  it('ambiguityRate is 0 when no ambiguous events', () => {
    const s = statsWithHealth(100, 0, 0, 0);
    const m = computeMetrics(s);
    expect(m.ambiguity.ambiguityRate).toBe(0);
  });
});

// ── Performance metrics ────────────────────────────────────────────────────────

describe('computeMetrics() — performance metrics', () => {
  it('computes correct p50 for odd-length sample', () => {
    const s = emptyStats();
    s.totalEvents = 5;
    s.stageDurationSamples['total'] = [10, 20, 30, 40, 50];
    const m = computeMetrics(s);
    expect(m.performance.p50Ms).toBe(30);
    expect(m.performance.sampleSize).toBe(5);
  });

  it('computes correct p90 for 10-element sample', () => {
    const s = emptyStats();
    s.totalEvents = 10;
    s.stageDurationSamples['total'] = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const m = computeMetrics(s);
    expect(m.performance.p90Ms).toBe(90);
  });

  it('computes correct p99 for 100-element sample', () => {
    const s = emptyStats();
    s.totalEvents = 100;
    s.stageDurationSamples['total'] = Array.from({ length: 100 }, (_, i) => (i + 1) * 10);
    const m = computeMetrics(s);
    expect(m.performance.p99Ms).toBe(990);
  });

  it('avgMs is the arithmetic mean', () => {
    const s = emptyStats();
    s.totalEvents = 4;
    s.stageDurationSamples['total'] = [100, 200, 300, 400];
    const m = computeMetrics(s);
    expect(m.performance.avgMs).toBe(250);
  });

  it('single-sample gives identical p50/p90/p99', () => {
    const s = emptyStats();
    s.totalEvents = 1;
    s.stageDurationSamples['total'] = [123];
    const m = computeMetrics(s);
    expect(m.performance.p50Ms).toBe(123);
    expect(m.performance.p90Ms).toBe(123);
    expect(m.performance.p99Ms).toBe(123);
  });
});

// ── Provider metrics ───────────────────────────────────────────────────────────

describe('computeMetrics() — provider metrics', () => {
  it('computes avgContribution correctly', () => {
    const s = emptyStats();
    s.totalEvents = 10;
    s.providerContributionFrequencies['ARIA'] = 4;
    s.providerContributionTotals['ARIA']      = 120;  // avg = 30
    const m = computeMetrics(s);
    const aria = m.providers.find(p => p.name === 'ARIA');
    expect(aria).toBeDefined();
    expect(aria!.avgContribution).toBe(30);
    expect(aria!.contributionFrequency).toBeCloseTo(0.4, 4);
    expect(aria!.appearanceCount).toBe(4);
  });

  it('avgContribution is 0 for provider that appeared 0 times', () => {
    const s = emptyStats();
    s.totalEvents = 10;
    s.providerContributionTotals['CSS'] = 0;
    s.providerContributionFrequencies['CSS'] = 0;
    const m = computeMetrics(s);
    const css = m.providers.find(p => p.name === 'CSS');
    expect(css?.avgContribution).toBe(0);
  });

  it('providers are sorted by contributionFrequency descending', () => {
    const s = emptyStats();
    s.totalEvents = 100;
    s.providerContributionFrequencies = { A: 80, B: 30, C: 50 };
    s.providerContributionTotals      = { A: 0, B: 0, C: 0 };
    const m = computeMetrics(s);
    expect(m.providers[0].name).toBe('A');
    expect(m.providers[1].name).toBe('C');
    expect(m.providers[2].name).toBe('B');
  });
});

// ── Metadata provenance ────────────────────────────────────────────────────────

describe('computeMetrics() — metadata', () => {
  it('populates metadata.sourceEvents from stats.totalEvents', () => {
    const s = statsWithHealth(50, 0, 0, 0);
    const m = computeMetrics(s);
    expect(m.metadata.sourceEvents).toBe(50);
  });

  it('populates metadata.aggregationWindow from stats window', () => {
    const s = emptyStats();
    s.windowStart = 1000;
    s.windowEnd   = 2000;
    const m = computeMetrics(s);
    expect(m.metadata.aggregationWindow.start).toBe(1000);
    expect(m.metadata.aggregationWindow.end).toBe(2000);
  });

  it('populates metadata.filters from passed AggregateOptions', () => {
    const opts: AggregateOptions = { filters: { sessionId: 'abc-123', pageKey: '/login' } };
    const m = computeMetrics(emptyStats(), opts);
    expect(m.metadata.filters?.sessionId).toBe('abc-123');
    expect(m.metadata.filters?.pageKey).toBe('/login');
  });

  it('metadata.filters is undefined when no opts passed', () => {
    const m = computeMetrics(emptyStats());
    expect(m.metadata.filters).toBeUndefined();
  });

  it('metadata.computedAt is a recent timestamp', () => {
    const before = Date.now();
    const m = computeMetrics(emptyStats());
    const after = Date.now();
    expect(m.metadata.computedAt).toBeGreaterThanOrEqual(before);
    expect(m.metadata.computedAt).toBeLessThanOrEqual(after);
  });
});

// ── Property tests: rates are consistent with counts ─────────────────────────

describe('computeMetrics() — property: rates consistent with counts', () => {
  function randomStats(): AggregateStats {
    const resolved  = Math.floor(Math.random() * 80);
    const failed    = Math.floor(Math.random() * 10);
    const ambiguous = Math.floor(Math.random() * 10);
    const legacy    = Math.floor(Math.random() * 10);
    return statsWithHealth(resolved, failed, ambiguous, legacy);
  }

  it('successRate = successCount / totalCount for 100 random inputs', () => {
    for (let i = 0; i < 100; i++) {
      const s = randomStats();
      const m = computeMetrics(s);
      if (m.health.totalCount > 0) {
        expect(m.health.successRate).toBeCloseTo(
          m.health.successCount / m.health.totalCount, 3
        );
      }
    }
  });

  it('no rate exceeds 1.0 for 100 random inputs', () => {
    for (let i = 0; i < 100; i++) {
      const m = computeMetrics(randomStats());
      expect(m.health.successRate).toBeLessThanOrEqual(1.0);
      expect(m.health.failureRate).toBeLessThanOrEqual(1.0);
      expect(m.health.recoveryRate).toBeLessThanOrEqual(1.0);
      expect(m.health.legacyRate).toBeLessThanOrEqual(1.0);
      expect(m.ambiguity.ambiguityRate).toBeLessThanOrEqual(1.0);
    }
  });

  it('no rate is negative for 100 random inputs', () => {
    for (let i = 0; i < 100; i++) {
      const m = computeMetrics(randomStats());
      expect(m.health.successRate).toBeGreaterThanOrEqual(0);
      expect(m.health.failureRate).toBeGreaterThanOrEqual(0);
    }
  });
});
