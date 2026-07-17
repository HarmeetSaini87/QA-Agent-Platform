/**
 * resolverProducer.ts — Operational Platform (Bucket A, WP-O4)
 *
 * The Resolver producer: maps the engine's existing `ResolutionEvent` onto the
 * frozen PR-3 envelope and emits it at the telemetry persistence boundary.
 *
 * ENGINE IS FROZEN. All mapping lives HERE, so the engine's only change is a
 * single fire-and-forget call in PersistingTelemetryEmitter.emit(), beside the
 * sink.persist() it already performs. No resolver logic, no ResolutionEvent
 * field, and no existing telemetry behaviour is altered — the resolver's own
 * NDJSON stream continues exactly as before.
 *
 * PRODUCER NEUTRALITY (qualification gate): the platform WRAPS, CORRELATES and
 * PERSISTS. Nothing else. The payload is the ResolutionEvent itself, held by
 * reference and never rewritten, filtered or defaulted — a payload read back off
 * disk is identical to the event the resolver produced (RP-5xx).
 *
 * Mapping (ResolutionEvent -> envelope):
 *   locatorId       <- locatorId          (mandatory — see Correlation Law below)
 *   operationId     <- executionId        (OQ-3 normalization to the neutral run id)
 *   stepId          <- stepId
 *   pageKey         <- pageKey
 *   occurredAt      <- timestamp          (event time, NOT emit time)
 *   producerVersion <- eventSchemaVersion (the payload's OWN version — reused,
 *                                          not a parallel constant that could drift)
 *   payload         <- the ResolutionEvent itself
 *
 * ADR-002 Decision 1: emission failures must never propagate to the test runner.
 */
import { makeOperationalEnvelope } from '../operationalEnvelopeFactory';
import { defaultOperationalNDJSONSink, type OperationalSink } from '../operationalSink';
import type { OperationalEnvelope } from '../types/operationalEnvelope';
import type { IndexExtractor } from '../index/indexTypes';
import type { ResolutionEvent } from '../../data/types';

/**
 * Resolver's secondary index keys (WP-O6). Owned HERE, not by the index: the
 * index core must never learn a payload shape (Payload Authority Law), so when
 * ResolutionEvent evolves this function changes and the index does not.
 * Pure, total, never throws — `null` means "absent for this event".
 */
export const resolverIndexExtractor: IndexExtractor = (payload: unknown) => {
  const p = payload as Partial<ResolutionEvent> | null | undefined;
  return {
    decision:     p?.decision     ?? null,
    winnerSource: p?.winnerSource ?? null,
  };
};

// ── Correlation Law skip counter ──────────────────────────────────────────────
// ResolutionEvent.locatorId is `string | null` — unlike HealEvent, the resolver
// can produce events with no Locator repository entry. The Operational
// Correlation Law is explicit: no event is emitted that cannot be correlated by
// locatorId. Skipping those is CONFORMANCE, not a workaround.
//
// But a silent skip is an invisible hole in the dataset, so the skips are
// counted. At W0 this answers "how much resolver telemetry is uncorrelatable?"
// with a number instead of a guess — and if that number is large, it is evidence
// the Law (or the envelope) needs revisiting, which is an ADR conversation.
//
// These are an Operational KPI, not debug output: a raw skip count means nothing
// without the denominator, so the emitted count and the rate are exposed too.
let _skipped = 0;
let _emitted = 0;

/** Resolver events skipped as uncorrelatable (no usable locatorId) since last reset. */
export function resolverSkipCount(): number {
  return _skipped;
}

/** Resolver events successfully handed to the sink since last reset. */
export function resolverEmitCount(): number {
  return _emitted;
}

/**
 * Fraction of resolver events dropped for being uncorrelatable, 0..1.
 * Returns 0 when nothing has been seen — an untouched resolver has no loss,
 * and 0/0 must not surface as NaN in a KPI.
 */
export function resolverSkipRate(): number {
  const total = _skipped + _emitted;
  return total === 0 ? 0 : _skipped / total;
}

/** Reset all resolver KPI counters (tests, or per-run reporting). */
export function resetResolverCounters(): void {
  _skipped = 0;
  _emitted = 0;
}

/**
 * Map a ResolutionEvent onto an OperationalEnvelope.
 * Returns `null` when the event cannot be correlated (no usable locatorId).
 * Pure — no I/O, no validation (the sink is the gate).
 */
export function toResolverEnvelope(event: ResolutionEvent): OperationalEnvelope<ResolutionEvent> | null {
  // Correlation Law gate. Empty/whitespace counts as absent: a blank string is
  // not a correlation key, and the validator would reject it downstream anyway.
  if (typeof event.locatorId !== 'string' || event.locatorId.trim() === '') return null;

  return makeOperationalEnvelope({
    producer:        'resolver',
    // The resolver payload already versions itself. Reuse that rather than
    // introducing a second constant that would silently drift from it.
    producerVersion: event.eventSchemaVersion,
    locatorId:       event.locatorId,
    // Resolver calls it executionId; the envelope normalizes every producer's
    // run identity to operationId (OQ-3).
    operationId:     event.executionId ?? null,
    stepId:          event.stepId ?? null,
    pageKey:         event.pageKey ?? null,
    // `timestamp` is stamped when the resolution occurred. Using the current
    // clock would record when telemetry was flushed, not when the event happened.
    occurredAt:      event.timestamp,
    payload:         event,
  });
}

/**
 * Emit resolver events to the Operational Platform. Fire-and-forget: returns
 * void, never throws, never blocks the run.
 *
 * @param sink injectable for tests; defaults to the production NDJSON sink.
 */
export function emitResolverEvents(
  events: readonly ResolutionEvent[],
  sink: OperationalSink = defaultOperationalNDJSONSink,
): void {
  for (const event of events) {
    try {
      const envelope = toResolverEnvelope(event);
      if (envelope === null) {
        // Expected condition, not an error — count it, don't log it. Warning per
        // event would flood the runner for something we know happens normally.
        _skipped++;
        continue;
      }
      _emitted++;
      void Promise.resolve(sink.emit(envelope))
        .catch(e => console.warn('[resolverProducer] emit failed:', (e as Error)?.message));
    } catch (e) {
      console.warn('[resolverProducer] Failed to map resolution event:', (e as Error)?.message);
    }
  }
}
