/**
 * analyticsTypes.ts — Operational Platform (Bucket A, WP-O7)
 *
 * The wire contracts for operational analytics: what an aggregation returns, and
 * what a caller is promised when there is nothing to aggregate.
 *
 * PAYLOAD AUTHORITY LAW: nothing here names a payload field. `byTier`,
 * `byDecision` and `byWinnerSource` are Record<string, number> — open maps keyed
 * by whatever a producer's extractor declared. Typing them as unions of today's
 * tier or decision values would make this module the second place that knows a
 * payload shape, and every producer change would break it.
 *
 * DERIVED ARTIFACT LAW: these describe a view computed from the streams. Nothing
 * here is stored, and none of it is a source of truth.
 */
import type { OperationalProducer } from '../types/operationalEnvelope';

/** One locator's event volume — the unit of every "top N" list here. */
export interface LocatorEventCount {
  locatorId: string;
  events:    number;
}

/** The window a caller asked for. `null` on a side means unbounded, not zero. */
export interface AnalyticsWindow {
  fromMs: number | null;
  toMs:   number | null;
}

/**
 * Diagnostics for the empty state: distinguishes "no data" from "data failed to parse".
 *
 * Without this, a zeroed result is ambiguous — a platform that has not run yet
 * and a platform whose streams are unreadable look identical, and the second is
 * an incident. These counts make the caller able to tell them apart.
 */
export interface AnalyticsSource {
  filesRead:          number;
  malformedLines:     number;
  invalidRecords:     number;
  duplicatesDropped:  number;
  totalEventsIndexed: number;
}

export interface HealingAnalytics {
  totalEvents:      number;
  distinctLocators: number;
  /** Keyed by the healing extractor's declared `tier`; absent tiers bucket as 'unknown'. */
  byTier:           Record<string, number>;
  topLocators:      LocatorEventCount[];
  earliestMs:       number | null;
  latestMs:         number | null;
}

/**
 * Process-local counters since last restart — NOT derived from the streams.
 * Documented on the wire via `processLocal` so a dashboard never presents these
 * as historical stream facts.
 */
export interface ResolverProducerKpi {
  skipCount:    number;
  emitCount:    number;
  skipRate:     number;
  processLocal: true;
}

export interface ResolverAnalytics {
  totalEvents:      number;
  distinctLocators: number;
  /** Keyed by the resolver extractor's declared `decision`; absent buckets as 'unknown'. */
  byDecision:       Record<string, number>;
  /** Keyed by the resolver extractor's declared `winnerSource`; absent buckets as 'unknown'. */
  byWinnerSource:   Record<string, number>;
  topLocators:      LocatorEventCount[];
  earliestMs:       number | null;
  latestMs:         number | null;
  producerKpi:      ResolverProducerKpi;
}

/**
 * One locator across every producer — the Correlation Law's payoff, as a row:
 * what did healing, the resolver and (once WP-O5 lands) the recorder each say
 * about this element?
 */
export interface LocatorHealthRow {
  locatorId:   string;
  totalEvents: number;
  /**
   * ALWAYS carries all three producer keys, zero-filled. A missing key and a zero
   * mean different things to a dashboard — "we don't know" versus "we know it is
   * none" — and only the second is true here.
   */
  byProducer:  Record<OperationalProducer, number>;
  /** Only the producers that actually spoke, in stable healing/resolver/widget order. */
  producers:   OperationalProducer[];
  firstSeenMs: number;
  lastSeenMs:  number;
}

export interface LocatorHealthAnalytics {
  distinctLocators:      number;
  /** Locators joined by more than one producer — counted over ALL locators, never just the returned rows. */
  multiProducerLocators: number;
  rows:                  LocatorHealthRow[];
}
