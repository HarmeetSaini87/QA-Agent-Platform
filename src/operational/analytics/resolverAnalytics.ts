/**
 * resolverAnalytics.ts — Operational Platform (Bucket A, WP-O7)
 *
 * Aggregates the resolver stream: how many resolutions, over how many distinct
 * elements, split by decision and by winning strategy — plus the producer's own
 * Correlation Law skip KPI, passed in.
 *
 * PAYLOAD AUTHORITY LAW: this module never reads a ResolutionEvent field.
 * `decision` and `winnerSource` arrive through extractSecondaryKeys() — the
 * resolver producer's own extractor — so when ResolutionEvent evolves,
 * resolverProducer.ts changes and this file does not.
 *
 * DERIVED ARTIFACT LAW: pure. No I/O, no cache, no writes.
 */
import { extractSecondaryKeys } from '../index/operationalIndex';
import { UNKNOWN, topLocatorCounts } from './analyticsShared';
import type { IndexedEvent } from '../index/indexTypes';
import type { ResolverAnalytics, ResolverProducerKpi } from './analyticsTypes';

/**
 * @param kpi REQUIRED and injected — deliberately not read from resolverProducer's
 *   module counters in here. Those counters are process-global and accumulate over
 *   an entire server lifetime, so reading them would make this function's output
 *   depend on unrelated run history: the same events would aggregate differently
 *   before and after some other suite ran, and no test could pin it. The impure
 *   read lives at one boundary instead — currentResolverKpi() in analyticsService.
 */
export function computeResolverAnalytics(
  events: readonly IndexedEvent[],
  kpi: ResolverProducerKpi,
  opts: { limit?: number } = {},
): ResolverAnalytics {
  // Filtered here rather than trusted from the caller — byDecision only means
  // anything for the resolver, so a mis-scoped array must not become a wrong number.
  const resolver = events.filter(e => e.producer === 'resolver');

  const byDecision:     Record<string, number> = {};
  const byWinnerSource: Record<string, number> = {};
  const perLocator      = new Map<string, number>();
  let earliestMs: number | null = null;
  let latestMs:   number | null = null;

  for (const e of resolver) {
    const keys         = extractSecondaryKeys(e);
    const decision     = keys.decision     ?? UNKNOWN;
    const winnerSource = keys.winnerSource ?? UNKNOWN;

    byDecision[decision]         = (byDecision[decision]         ?? 0) + 1;
    byWinnerSource[winnerSource] = (byWinnerSource[winnerSource] ?? 0) + 1;

    perLocator.set(e.locatorId, (perLocator.get(e.locatorId) ?? 0) + 1);

    if (earliestMs === null || e.occurredAt < earliestMs) earliestMs = e.occurredAt;
    if (latestMs   === null || e.occurredAt > latestMs)   latestMs   = e.occurredAt;
  }

  return {
    totalEvents:      resolver.length,
    distinctLocators: perLocator.size,
    byDecision,
    byWinnerSource,
    topLocators:      topLocatorCounts(perLocator, opts.limit),
    earliestMs,
    latestMs,
    producerKpi:      kpi,
  };
}
