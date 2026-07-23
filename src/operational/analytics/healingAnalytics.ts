/**
 * healingAnalytics.ts — Operational Platform (Bucket A, WP-O7)
 *
 * Aggregates the healing stream: how much healing happened, to how many distinct
 * elements, at which tiers, and over what span.
 *
 * PAYLOAD AUTHORITY LAW: this module never reads a healing payload field. `tier`
 * arrives through extractSecondaryKeys() — the healing producer's own extractor —
 * so when HealEvent evolves, healingProducer.ts changes and this file does not.
 * A direct `payload.tier` read here would make analytics the second owner of the
 * healing schema.
 *
 * DERIVED ARTIFACT LAW: pure. No I/O, no cache, no writes — given the same events
 * it returns the same result, and it never touches the streams.
 */
import { extractSecondaryKeys } from '../index/operationalIndex';
import { UNKNOWN, topLocatorCounts } from './analyticsShared';
import type { IndexedEvent } from '../index/indexTypes';
import type { HealingAnalytics } from './analyticsTypes';

export function computeHealingAnalytics(
  events: readonly IndexedEvent[],
  opts: { limit?: number } = {},
): HealingAnalytics {
  // Filtered here rather than trusted from the caller. The function is named for
  // one producer and its byTier only means anything for that producer — counting
  // a caller's mis-scoped array would report a number that is quietly wrong.
  const healing = events.filter(e => e.producer === 'healing');

  const byTier:     Record<string, number> = {};
  const perLocator = new Map<string, number>();
  let earliestMs: number | null = null;
  let latestMs:   number | null = null;

  for (const e of healing) {
    const tier = extractSecondaryKeys(e).tier ?? UNKNOWN;
    byTier[tier] = (byTier[tier] ?? 0) + 1;

    perLocator.set(e.locatorId, (perLocator.get(e.locatorId) ?? 0) + 1);

    if (earliestMs === null || e.occurredAt < earliestMs) earliestMs = e.occurredAt;
    if (latestMs   === null || e.occurredAt > latestMs)   latestMs   = e.occurredAt;
  }

  return {
    totalEvents:      healing.length,
    distinctLocators: perLocator.size,
    byTier,
    topLocators:      topLocatorCounts(perLocator, opts.limit),
    earliestMs,
    latestMs,
  };
}
