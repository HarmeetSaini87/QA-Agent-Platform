/**
 * analyticsShared.ts — Operational Platform (Bucket A, WP-O7)
 *
 * The few decisions every analytics view must make identically: how a display
 * limit is resolved, how an absent producer-declared key is bucketed, and how a
 * ranking breaks its ties.
 *
 * These live together because three views agreeing by coincidence is not the same
 * as three views agreeing by construction. A tie-break that drifts in one file
 * makes two endpoints disagree about who ranks fifth off the same index — and
 * that disagreement would look like a data problem, not a code one.
 *
 * DERIVED ARTIFACT LAW: pure helpers. No I/O, no cache, no writes.
 */
import type { LocatorEventCount } from './analyticsTypes';

export const DEFAULT_LIMIT = 20;
export const MIN_LIMIT     = 1;
export const MAX_LIMIT     = 200;

/**
 * The bucket for a producer-declared key that was absent.
 *
 * Not a dropped row: these keys are producer-declared, so an event without one is
 * a fact about the producer worth showing. Silently discarding it would make the
 * totals disagree with the stream and hide exactly the gap worth seeing.
 */
export const UNKNOWN = 'unknown';

/**
 * Resolve a display limit to a usable one.
 *
 * Clamped HERE and not only at the route, because `slice(0, n)` reads a negative
 * n as "drop the last row" — a silently wrong answer rather than a loud one. The
 * route is the only caller today; this makes the next one safe by construction
 * instead of by memory.
 */
export function resolveLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), MIN_LIMIT), MAX_LIMIT);
}

/** Ascending locatorId — the tie-break every ranking in this module shares. */
export function compareLocatorId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Rank locators by event count, descending, tie-broken by locatorId so the same
 * input always yields the same list. Without the tie-break, Map insertion order
 * would leak into a ranking and two reads of one index could disagree.
 */
export function topLocatorCounts(
  perLocator: Map<string, number>,
  limit?: number,
): LocatorEventCount[] {
  return [...perLocator.entries()]
    .map(([locatorId, count]) => ({ locatorId, events: count }))
    .sort((a, b) => b.events - a.events || compareLocatorId(a.locatorId, b.locatorId))
    .slice(0, resolveLimit(limit));
}
