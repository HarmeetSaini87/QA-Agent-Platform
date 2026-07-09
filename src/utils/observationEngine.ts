/**
 * observationEngine.ts — Phase 5C: Observation Engine
 *
 * The ObservationEngine derives Observations from ResolutionMetrics.
 * It follows the same registry pattern as every other extensible subsystem:
 *   - Providers register via OBSERVATION_PROVIDERS
 *   - Each provider is self-contained (name, priority, observe())
 *   - One provider's failure never stops others (isolated in try/catch)
 *   - Output is sorted by severity then priority
 *
 * Architecture invariants:
 *   - ObservationEngine is a pure function. No filesystem access. No I/O.
 *   - Observations describe FACTS. Never opinions or suggestions.
 *   - Providers consume ResolutionMetrics. They never read AggregateStats,
 *     NDJSON files, or any runtime state.
 *   - Recommendations are the RecommendationEngine's responsibility, not ours.
 *
 * Memory boundary:
 *   ResolutionMetrics
 *       ↓  [pure computation — only this file and recommendationEngine.ts below]
 *   Observation[]
 *       ↓
 *   RecommendationEngine
 */

import type {
  ResolutionMetrics,
  Observation,
  ObservationCategory,
  ObservationSeverity,
} from '../data/types';
import { OBSERVATION_SCHEMA_VERSION } from '../data/types';

// ── ObservationProvider contract ───────────────────────────────────────────────
// Same shape as every other provider in the platform.

export interface ObservationProvider {
  name:     string;
  priority: number;
  /** Returns facts derived from metrics. Must never throw. */
  observe(metrics: ResolutionMetrics): Observation[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _obs(
  provider: string,
  category: ObservationCategory,
  severity: ObservationSeverity,
  metricKey: string,
  numericValue: number,
  sampleSize: number,
  fact: string,
): Observation {
  return {
    schemaVersion: OBSERVATION_SCHEMA_VERSION,
    id:            `${provider}:${metricKey}`,
    provider,
    category,
    severity,
    fact,
    metricKey,
    numericValue,
    sampleSize,
  };
}

function _pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

// ── HealthObservationProvider ──────────────────────────────────────────────────
// Emits observations about resolution success, failure, recovery, and healing rates.

const HealthObservationProvider: ObservationProvider = {
  name:     'HealthObservationProvider',
  priority: 100,
  observe(metrics: ResolutionMetrics): Observation[] {
    const { health } = metrics;
    if (health.totalCount === 0) return [];

    const obs: Observation[] = [];
    const n = health.totalCount;

    // Success rate
    const successSev: ObservationSeverity =
      health.successRate >= 0.95 ? 'info' :
      health.successRate >= 0.80 ? 'warning' : 'critical';
    obs.push(_obs(
      'HealthObservationProvider', 'health', successSev,
      'health.successRate', health.successRate, n,
      `Resolution succeeded in ${_pct(health.successRate)} of steps (${health.successCount}/${n}).`,
    ));

    // Failure rate — only emit when non-zero to avoid noise
    if (health.failureCount > 0) {
      const failSev: ObservationSeverity = health.failureRate >= 0.10 ? 'critical' : 'warning';
      obs.push(_obs(
        'HealthObservationProvider', 'health', failSev,
        'health.failureRate', health.failureRate, n,
        `Resolution failed in ${_pct(health.failureRate)} of steps (${health.failureCount}/${n}).`,
      ));
    }

    // Recovery rate — high recovery suggests primary selectors are unstable
    if (health.recoveryCount > 0) {
      const recSev: ObservationSeverity = health.recoveryRate >= 0.20 ? 'warning' : 'info';
      obs.push(_obs(
        'HealthObservationProvider', 'health', recSev,
        'health.recoveryRate', health.recoveryRate, n,
        `Recovery strategy fired in ${_pct(health.recoveryRate)} of steps (${health.recoveryCount}/${n}).`,
      ));
    }

    // Legacy rate — high legacy usage means resolver feature flag is mostly off
    if (health.legacyCount > 0) {
      obs.push(_obs(
        'HealthObservationProvider', 'health', 'info',
        'health.legacyRate', health.legacyRate, n,
        `Legacy page.locator() path used in ${_pct(health.legacyRate)} of steps (${health.legacyCount}/${n}).`,
      ));
    }

    return obs;
  },
};

// ── ProviderObservationProvider ────────────────────────────────────────────────
// Emits observations about individual provider contribution effectiveness.

const ProviderObservationProvider: ObservationProvider = {
  name:     'ProviderObservationProvider',
  priority: 80,
  observe(metrics: ResolutionMetrics): Observation[] {
    if (metrics.health.totalCount === 0 || metrics.providers.length === 0) return [];

    const obs: Observation[] = [];
    const n = metrics.health.totalCount;

    for (const p of metrics.providers) {
      // Providers that appear in < 5% of steps are candidates for reconsideration
      const sev: ObservationSeverity =
        p.contributionFrequency >= 0.30 ? 'info' :
        p.contributionFrequency >= 0.05 ? 'info' : 'warning';

      obs.push(_obs(
        'ProviderObservationProvider', 'provider', sev,
        `provider.${p.name}.frequency`, p.contributionFrequency, n,
        `${p.name} contributed evidence in ${_pct(p.contributionFrequency)} of steps ` +
        `(${p.appearanceCount}/${n}), avg contribution ${p.avgContribution.toFixed(1)} pts.`,
      ));
    }

    return obs;
  },
};

// ── PerformanceObservationProvider ────────────────────────────────────────────
// Emits observations about resolution pipeline latency.

const PerformanceObservationProvider: ObservationProvider = {
  name:     'PerformanceObservationProvider',
  priority: 60,
  observe(metrics: ResolutionMetrics): Observation[] {
    const { performance } = metrics;
    if (performance.sampleSize === 0) return [];

    const obs: Observation[] = [];
    const n = performance.sampleSize;

    // p90 threshold: >500ms is slow for element resolution
    const p90Sev: ObservationSeverity =
      performance.p90Ms <= 200 ? 'info' :
      performance.p90Ms <= 500 ? 'warning' : 'critical';

    obs.push(_obs(
      'PerformanceObservationProvider', 'performance', p90Sev,
      'performance.p90Ms', performance.p90Ms, n,
      `p90 resolution time is ${performance.p90Ms}ms (p50=${performance.p50Ms}ms, p99=${performance.p99Ms}ms, n=${n}).`,
    ));

    // Flag high p99/p90 spread — indicates tail latency outliers
    if (performance.p99Ms > performance.p90Ms * 3 && performance.p99Ms > 1000) {
      obs.push(_obs(
        'PerformanceObservationProvider', 'performance', 'warning',
        'performance.tailLatency', performance.p99Ms, n,
        `p99 (${performance.p99Ms}ms) is ${(performance.p99Ms / performance.p90Ms).toFixed(1)}× p90 — ` +
        `significant tail latency outliers present.`,
      ));
    }

    return obs;
  },
};

// ── AmbiguityObservationProvider ───────────────────────────────────────────────
// Emits observations about ambiguous decision outcomes.

const AmbiguityObservationProvider: ObservationProvider = {
  name:     'AmbiguityObservationProvider',
  priority: 40,
  observe(metrics: ResolutionMetrics): Observation[] {
    const { ambiguity } = metrics;
    if (ambiguity.totalCount === 0) return [];

    const obs: Observation[] = [];
    const n = ambiguity.totalCount;

    if (ambiguity.ambiguityCount > 0) {
      const sev: ObservationSeverity =
        ambiguity.ambiguityRate <= 0.05 ? 'info' :
        ambiguity.ambiguityRate <= 0.15 ? 'warning' : 'critical';

      obs.push(_obs(
        'AmbiguityObservationProvider', 'ambiguity', sev,
        'ambiguity.rate', ambiguity.ambiguityRate, n,
        `AMBIGUOUS outcome occurred in ${_pct(ambiguity.ambiguityRate)} of steps ` +
        `(${ambiguity.ambiguityCount}/${n}).`,
      ));
    }

    return obs;
  },
};

// ── OBSERVATION_PROVIDERS registry ────────────────────────────────────────────
// Add new providers here. Priority controls evaluation order (highest first).
// To add a new category: implement ObservationProvider, add to this array.

export const OBSERVATION_PROVIDERS: ObservationProvider[] = [
  HealthObservationProvider,      // 100
  ProviderObservationProvider,    //  80
  PerformanceObservationProvider, //  60
  AmbiguityObservationProvider,   //  40
];

// ── SEVERITY ordering for output sort ─────────────────────────────────────────
const SEVERITY_RANK: Record<ObservationSeverity, number> = {
  critical: 0,
  warning:  1,
  info:     2,
};

// ── deriveObservations() ───────────────────────────────────────────────────────
// Public API — pure function.
// Runs all registered providers, isolates failures, returns sorted Observation[].

export function deriveObservations(
  metrics: ResolutionMetrics,
  providers: ObservationProvider[] = OBSERVATION_PROVIDERS,
): Observation[] {
  const sorted = providers.slice().sort((a, b) => b.priority - a.priority);
  const all: Observation[] = [];

  for (const provider of sorted) {
    try {
      const results = provider.observe(metrics);
      all.push(...results);
    } catch (e) {
      // Provider failure is isolated — never stops the pipeline
      console.warn(`[ObservationEngine] ${provider.name} threw:`, (e as Error).message);
    }
  }

  // Sort: severity first (critical → warning → info), then by provider priority
  return all.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.id.localeCompare(b.id);
  });
}
