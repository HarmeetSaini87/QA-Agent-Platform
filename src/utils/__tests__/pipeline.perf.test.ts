/**
 * pipeline.perf.test.ts — Sprint 3: Pipeline Stage Timing
 *
 * Measures and enforces latency budgets for each pure pipeline stage:
 *   Phase 3A: Candidate Generation   (collectCandidates)
 *   Phase 3B: Evidence Evaluation    (evaluateEvidence)
 *   Phase 3C: Decision Engine        (decide)
 *   Phase 5B: MetricsEngine          (computeMetrics)
 *   Phase 5C: ObservationEngine      (deriveObservations)
 *   Phase 5C: RecommendationEngine   (deriveRecommendations)
 *
 * All stages are pure functions — no Playwright, no filesystem.
 *
 * Targets (p99 over 1000 iterations):
 *   Candidate Generation   < 5ms
 *   Evidence Evaluation    < 5ms
 *   Decision Engine        < 1ms
 *   MetricsEngine          < 5ms
 *   ObservationEngine      < 5ms
 *   RecommendationEngine   < 2ms
 *   Full pure pipeline     < 15ms
 */

import { describe, it, expect } from 'vitest';
import { collectCandidates }  from '../candidateCollector';
import { evaluateEvidence }   from '../evidenceEvaluator';
import { decide }             from '../decisionEngine';
import { computeMetrics }     from '../metricsEngine';
import { deriveObservations } from '../observationEngine';
import { deriveRecommendations } from '../recommendationEngine';
import { METRICS_SCHEMA_VERSION } from '../../data/types';
import type { AggregateStats } from '../../data/types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function percentile(samples: number[], p: number): number {
  const sorted = samples.slice().sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

function measureMs(fn: () => void, iterations = 1000): { p50: number; p90: number; p99: number; avg: number } {
  const samples: number[] = [];
  // warm-up
  for (let i = 0; i < 50; i++) fn();
  // measure
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    fn();
    samples.push(performance.now() - t);
  }
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  return { p50: percentile(samples, 50), p90: percentile(samples, 90), p99: percentile(samples, 99), avg };
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const RESOLVER_CTX = {
  primarySelector: '#submit-btn',
  selectorType:    'css' as const,
  signals: {
    ariaLabel:    { value: 'Submit Form', confidence: 0.9 },
    innerText:    { value: 'Submit',      confidence: 0.8 },
    classTokens:  { value: 'btn btn-primary submit', confidence: 0.5 },
  },
  pageKey:   '/checkout',
  eventType: 'click',
};

function emptyAggregateStats(): AggregateStats {
  return {
    metricsSchemaVersion: METRICS_SCHEMA_VERSION,
    windowStart: 0, windowEnd: 0, totalEvents: 1000,
    decisionCounts: { RESOLVED: 900, AMBIGUOUS: 50, FAILED_NOT_FOUND: 50 },
    sourceCounts: { ARIA: 600, CSS: 200, Text: 100 },
    recoveryCounts: { none: 900, PipelineRetryStrategy: 50, HealingStrategy: 50 },
    pageKeyCounts: { '/checkout': 400, '/login': 300, '/dashboard': 300 },
    candidateCountSum: 4000,
    providerContributionTotals:      { ARIA: 24000, Text: 9000, CSS: 7500 },
    providerContributionFrequencies: { ARIA: 800, Text: 700, CSS: 650 },
    stageDurationSamples: {
      total: Array.from({ length: 1000 }, (_, i) => 20 + (i % 200)),
    },
  };
}

// ── Stage timing tests ────────────────────────────────────────────────────────

describe('Pipeline stage latency — Phase 3A: Candidate Generation', () => {
  it('collectCandidates p99 < 5ms over 1000 iterations', () => {
    const { p99, avg } = measureMs(() => collectCandidates(RESOLVER_CTX));
    console.log(`  collectCandidates: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(5);
  });
});

describe('Pipeline stage latency — Phase 3B: Evidence Evaluation', () => {
  it('evaluateEvidence p99 < 5ms over 1000 iterations', () => {
    const { candidates } = collectCandidates(RESOLVER_CTX);
    const { p99, avg } = measureMs(() => evaluateEvidence(candidates, RESOLVER_CTX));
    console.log(`  evaluateEvidence: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(5);
  });
});

describe('Pipeline stage latency — Phase 3C: Decision Engine', () => {
  it('decide p99 < 1ms over 1000 iterations', () => {
    const { candidates } = collectCandidates(RESOLVER_CTX);
    const { candidates: scored } = evaluateEvidence(candidates, RESOLVER_CTX);
    const { p99, avg } = measureMs(() => decide(scored));
    console.log(`  decide: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(1);
  });
});

describe('Pipeline stage latency — Full pure pipeline (3A+3B+3C)', () => {
  it('full pipeline p99 < 15ms over 1000 iterations', () => {
    const { p99, avg } = measureMs(() => {
      const { candidates } = collectCandidates(RESOLVER_CTX);
      const { candidates: scored } = evaluateEvidence(candidates, RESOLVER_CTX);
      decide(scored);
    });
    console.log(`  full pure pipeline: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(15);
  });
});

describe('Pipeline stage latency — Phase 5B: MetricsEngine', () => {
  it('computeMetrics p99 < 5ms over 1000 iterations', () => {
    const stats = emptyAggregateStats();
    const { p99, avg } = measureMs(() => computeMetrics(stats));
    console.log(`  computeMetrics: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(5);
  });
});

describe('Pipeline stage latency — Phase 5C: ObservationEngine', () => {
  it('deriveObservations p99 < 5ms over 1000 iterations', () => {
    const metrics = computeMetrics(emptyAggregateStats());
    const { p99, avg } = measureMs(() => deriveObservations(metrics));
    console.log(`  deriveObservations: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(5);
  });
});

describe('Pipeline stage latency — Phase 5C: RecommendationEngine', () => {
  it('deriveRecommendations p99 < 2ms over 1000 iterations', () => {
    const metrics = computeMetrics(emptyAggregateStats());
    const observations = deriveObservations(metrics);
    const { p99, avg } = measureMs(() => deriveRecommendations(observations));
    console.log(`  deriveRecommendations: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(2);
  });
});

describe('Pipeline stage latency — Full intelligence pipeline (5B+5C)', () => {
  it('full intelligence pipeline p99 < 20ms over 1000 iterations', () => {
    const stats = emptyAggregateStats();
    const { p99, avg } = measureMs(() => {
      const metrics = computeMetrics(stats);
      const observations = deriveObservations(metrics);
      deriveRecommendations(observations);
    });
    console.log(`  full intelligence pipeline: avg=${avg.toFixed(3)}ms p99=${p99.toFixed(3)}ms`);
    expect(p99).toBeLessThan(20);
  });
});
