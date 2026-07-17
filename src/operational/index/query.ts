/**
 * query.ts — Operational Platform (Bucket A, WP-O6)
 *
 * The query surface over an OperationalIndex. Read-only: every function returns
 * fresh arrays of events held by reference, and nothing here mutates the index,
 * the events, or the streams.
 *
 * These are QUERIES, not analytics. They locate and correlate; they do not
 * aggregate, score or summarise — that is WP-O7. The line matters: once this
 * module starts computing rates, the index stops being a derived lookup and
 * starts being a second source of truth.
 */
import type { OperationalProducer } from '../types/operationalEnvelope';
import type { OperationalIndex } from './operationalIndex';
import type { IndexedEvent, TimeRange } from './indexTypes';

/** All events for a locator, chronological. The Correlation Law's primary query. */
export function findByLocator(index: OperationalIndex, locatorId: string): IndexedEvent[] {
  return index.byLocator(locatorId);
}

/** All events for one run/operation, chronological — across every producer. */
export function findByOperation(index: OperationalIndex, operationId: string): IndexedEvent[] {
  return index.byOperation(operationId);
}

export function findByProducer(index: OperationalIndex, producer: OperationalProducer): IndexedEvent[] {
  return index.byProducer(producer);
}

export function findByPage(index: OperationalIndex, pageKey: string): IndexedEvent[] {
  return index.byPage(pageKey);
}

export function findByStep(index: OperationalIndex, stepId: string): IndexedEvent[] {
  return index.byStep(stepId);
}

export function findByEventId(index: OperationalIndex, eventId: string): IndexedEvent | undefined {
  return index.byEventId(eventId);
}

/**
 * Events whose occurredAt falls in [fromMs, toMs), chronological.
 * Ranges are half-open so adjacent windows tile without double-counting the
 * boundary instant.
 */
export function findByTimeRange(index: OperationalIndex, range: TimeRange): IndexedEvent[] {
  return index.all().filter(e => e.occurredAt >= range.fromMs && e.occurredAt < range.toMs);
}

/**
 * Events carrying a producer-declared secondary key, e.g.
 * findBySecondary(idx, 'tier', 'T2') or findBySecondary(idx, 'decision', 'RESOLVED').
 * Keys exist only where a producer registered an extractor for them.
 */
export function findBySecondary(index: OperationalIndex, field: string, value: string): IndexedEvent[] {
  return index.bySecondary(field, value);
}

/**
 * The healing timeline for one locator: every healing event, chronological.
 *
 * Convenience over correlation, NOT a payload interpretation — it filters on the
 * envelope's `producer`, so it stays true no matter how HealEvent evolves.
 */
export function findHealingTimeline(index: OperationalIndex, locatorId: string): IndexedEvent[] {
  return index.byLocator(locatorId).filter(e => e.producer === 'healing');
}

/**
 * One locator's events grouped by producer — the cross-stream correlation view
 * the Correlation Law exists to make possible: what did healing, the resolver and
 * the recorder each say about this element?
 */
export function correlateByLocator(
  index: OperationalIndex,
  locatorId: string,
): Record<OperationalProducer, IndexedEvent[]> {
  const events = index.byLocator(locatorId);
  return {
    healing:  events.filter(e => e.producer === 'healing'),
    resolver: events.filter(e => e.producer === 'resolver'),
    widget:   events.filter(e => e.producer === 'widget'),
  };
}

/** Locators that have events from more than one producer — the joinable set. */
export function findMultiProducerLocators(index: OperationalIndex): string[] {
  return index.locatorIds().filter(id => new Set(index.byLocator(id).map(e => e.producer)).size > 1);
}
