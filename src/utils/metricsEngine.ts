/**
 * metricsEngine.ts — Phase 5B: Metrics Engine
 *
 * The MetricsEngine computes ResolutionMetrics from AggregateStats.
 * It is a pure computation layer — no filesystem access, no I/O, no imports
 * of Node.js built-ins. Any input produces a deterministic output.
 *
 * Architecture invariants:
 *   - MetricsEngine never reads files. The only permitted input is AggregateStats.
 *   - MetricsEngine never mutates AggregateStats. Each call returns a new object.
 *   - All metrics expose both raw counts AND derived rates so consumers can
 *     assess statistical confidence (a 100% success rate means nothing at n=2).
 *   - PerformanceMetrics include sampleSize for the same reason.
 *
 * Memory boundary:
 *   AggregateStats (from ResolutionAggregator — the only I/O layer)
 *       ↓  [only pure computation below this line]
 *   ResolutionMetrics
 *       ↓
 *   ObservationEngine (Phase 5C)
 *       ↓
 *   RecommendationEngine (Phase 5C)
 */

import type {
  AggregateStats,
  AggregateOptions,
  ResolutionMetrics,
  MetricsMetadata,
  ResolutionHealthMetrics,
  ProviderMetrics,
  PerformanceMetrics,
  AmbiguityMetrics,
} from '../data/types';
import { METRICS_SCHEMA_VERSION, EVENT_SCHEMA_VERSION } from '../data/types';

// ── computeMetrics() ───────────────────────────────────────────────────────────
// Public API — pure function. Takes AggregateStats and the options used to
// produce it, returns a fully-provenanced ResolutionMetrics snapshot.
//
// opts is used only to populate metadata.filters — it does not change computation.

export function computeMetrics(stats: AggregateStats, opts?: AggregateOptions): ResolutionMetrics {
  const metadata: MetricsMetadata = {
    computedAt:        Date.now(),
    sourceEvents:      stats.totalEvents,
    aggregationWindow: { start: stats.windowStart, end: stats.windowEnd },
    filters:           opts?.filters,
  };

  return {
    metricsSchemaVersion:          METRICS_SCHEMA_VERSION,
    derivedFromEventSchemaVersion: EVENT_SCHEMA_VERSION,
    metadata,
    health:      _computeHealth(stats),
    providers:   _computeProviders(stats),
    performance: _computePerformance(stats),
    ambiguity:   _computeAmbiguity(stats),
  };
}

// ── Health Metrics ─────────────────────────────────────────────────────────────

function _computeHealth(stats: AggregateStats): ResolutionHealthMetrics {
  const total = stats.totalEvents;

  // All RESOLVED* outcomes are successes (RESOLVED, RESOLVED_VIA_*, RESOLVED_LEGACY)
  const successCount  = _sumByPrefix(stats.decisionCounts, 'RESOLVED', []);
  const recoveryCount = _sumByPrefix(stats.decisionCounts, 'RESOLVED_VIA_', []);
  const healingCount  = stats.decisionCounts['RESOLVED_VIA_HEALINGSTRATEGY'] ?? 0;
  const legacyCount   = stats.decisionCounts['RESOLVED_LEGACY'] ?? 0;
  const failureCount  = _sumByPrefix(stats.decisionCounts, 'FAILED_', []);

  return {
    totalCount:    total,
    successCount,
    successRate:   _rate(successCount,  total),
    recoveryCount,
    recoveryRate:  _rate(recoveryCount, total),
    healingCount,
    healingRate:   _rate(healingCount,  total),
    legacyCount,
    legacyRate:    _rate(legacyCount,   total),
    failureCount,
    failureRate:   _rate(failureCount,  total),
  };
}

// ── Provider Metrics ───────────────────────────────────────────────────────────

function _computeProviders(stats: AggregateStats): ProviderMetrics[] {
  const total     = stats.totalEvents;
  const providers = Object.keys({
    ...stats.providerContributionFrequencies,
    ...stats.providerContributionTotals,
  });

  return providers.map(name => {
    const appearanceCount = stats.providerContributionFrequencies[name] ?? 0;
    const totalContrib    = stats.providerContributionTotals[name]      ?? 0;
    return {
      name,
      appearanceCount,
      contributionFrequency: _rate(appearanceCount, total),
      avgContribution:       appearanceCount > 0 ? totalContrib / appearanceCount : 0,
    };
  }).sort((a, b) => b.contributionFrequency - a.contributionFrequency);
}

// ── Performance Metrics ────────────────────────────────────────────────────────

function _computePerformance(stats: AggregateStats): PerformanceMetrics {
  const samples = stats.stageDurationSamples['total'] ?? [];
  if (samples.length === 0) {
    return { sampleSize: 0, avgMs: 0, p50Ms: 0, p90Ms: 0, p99Ms: 0 };
  }

  const sorted = samples.slice().sort((a, b) => a - b);
  const sum    = sorted.reduce((acc, v) => acc + v, 0);

  return {
    sampleSize: sorted.length,
    avgMs:      Math.round(sum / sorted.length),
    p50Ms:      _percentile(sorted, 50),
    p90Ms:      _percentile(sorted, 90),
    p99Ms:      _percentile(sorted, 99),
  };
}

// ── Ambiguity Metrics ──────────────────────────────────────────────────────────

function _computeAmbiguity(stats: AggregateStats): AmbiguityMetrics {
  const total          = stats.totalEvents;
  const ambiguityCount = stats.decisionCounts['AMBIGUOUS'] ?? 0;

  // avgGap would require storing raw ambiguityGap values per event.
  // AggregateStats does not carry them (they are in individual events).
  // Phase 5C or a future aggregation pass can add ambiguityGapSamples.
  // For now, report 0 when no ambiguity events exist.
  return {
    totalCount:     total,
    ambiguityCount,
    ambiguityRate:  _rate(ambiguityCount, total),
    avgGap:         0,   // Phase 5C: add ambiguityGapSamples to AggregateStats
  };
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _rate(count: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((count / total) * 10_000) / 10_000;  // 4 decimal places
}

/** Sum all decision keys that start with `prefix`, excluding those that start with any exclude prefix. */
function _sumByPrefix(
  counts: Record<string, number>,
  prefix: string,
  excludePrefixes: string[],
): number {
  let sum = 0;
  for (const [key, count] of Object.entries(counts)) {
    if (!key.startsWith(prefix)) continue;
    if (excludePrefixes.some(ex => key.startsWith(ex))) continue;
    sum += count;
  }
  return sum;
}

function _percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sortedAsc.length) - 1;
  return sortedAsc[Math.max(0, Math.min(idx, sortedAsc.length - 1))];
}
