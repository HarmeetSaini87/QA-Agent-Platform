/**
 * locatorHealthAnalytics.ts — Operational Platform (Bucket A, WP-O7)
 *
 * Groups every producer's events by locatorId — the Correlation Law's payoff view.
 * One row per element: how much was said about it, by whom, and over what span.
 *
 * PAYLOAD AUTHORITY LAW: nothing here reads a payload at all. Every field used —
 * producer, locatorId, occurredAt — lives on the envelope, which is precisely why
 * this view stays true however any of the three producer schemas evolve.
 *
 * DERIVED ARTIFACT LAW: pure. No I/O, no cache, no writes.
 */
import { resolveLimit, compareLocatorId } from './analyticsShared';
import type { OperationalProducer } from '../types/operationalEnvelope';
import type { IndexedEvent } from '../index/indexTypes';
import type { LocatorHealthAnalytics, LocatorHealthRow } from './analyticsTypes';

/**
 * Stable producer order for every row's `producers` list. Fixed rather than
 * discovery-ordered so two locators never present the same set differently and a
 * dashboard can diff rows without re-sorting.
 *
 * Widget is listed though WP-O5 is deferred: the envelope has three producers, so
 * a permanent zero is the honest report — omitting the key would let a reader
 * infer the platform cannot see widgets rather than that they have not arrived.
 */
const PRODUCER_ORDER: readonly OperationalProducer[] = ['healing', 'resolver', 'widget'];

export function computeLocatorHealth(
  events: readonly IndexedEvent[],
  opts: { limit?: number } = {},
): LocatorHealthAnalytics {
  const acc = new Map<string, LocatorHealthRow>();

  for (const e of events) {
    let row = acc.get(e.locatorId);
    if (!row) {
      row = {
        locatorId:   e.locatorId,
        totalEvents: 0,
        // Zero-filled up front, never grown on demand: a caller must be able to
        // read row.byProducer.widget and get a number, not undefined.
        byProducer:  { healing: 0, resolver: 0, widget: 0 },
        producers:   [],
        firstSeenMs: e.occurredAt,
        lastSeenMs:  e.occurredAt,
      };
      acc.set(e.locatorId, row);
    }

    row.totalEvents++;
    row.byProducer[e.producer]++;
    if (e.occurredAt < row.firstSeenMs) row.firstSeenMs = e.occurredAt;
    if (e.occurredAt > row.lastSeenMs)  row.lastSeenMs  = e.occurredAt;
  }

  const all = [...acc.values()];
  for (const row of all) {
    row.producers = PRODUCER_ORDER.filter(p => row.byProducer[p] > 0);
  }

  // Counted over ALL locators, before the slice. A limit is a display concern —
  // "show me 10 rows" must never change what the platform reports as true. A total
  // that shrinks when a caller asks for fewer rows is not a total.
  const multiProducerLocators = all.filter(row => row.producers.length > 1).length;

  // locatorId breaks count ties so the ranking is deterministic rather than
  // whatever order the events happened to arrive in.
  const rows = all
    .sort((a, b) => b.totalEvents - a.totalEvents || compareLocatorId(a.locatorId, b.locatorId))
    .slice(0, resolveLimit(opts.limit));

  return {
    distinctLocators: acc.size,
    multiProducerLocators,
    rows,
  };
}
