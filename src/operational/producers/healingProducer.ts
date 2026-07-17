/**
 * healingProducer.ts — Operational Platform (Bucket A, WP-O3)
 *
 * The Healing producer: maps the engine's existing `HealEvent` onto the frozen
 * PR-3 envelope and emits it at the heal-log persistence boundary.
 *
 * ENGINE IS FROZEN. All mapping and emission logic lives HERE, in the
 * Operational bounded context, so the engine's only change is a single
 * fire-and-forget call at the boundary it already writes from
 * (`attachHealEvents` in src/ui/helpers/run-spawner.ts). No healing algorithm,
 * no heal-log behaviour, and no HealEvent field is altered.
 *
 * Reuse, don't rewrite (PR-3 §4): the payload IS the existing HealEvent. The
 * envelope adds correlation, not a parallel schema.
 *
 * Mapping (HealEvent -> envelope):
 *   locatorId   <- locatorId        (Correlation Law — HealEvent already has it)
 *   operationId <- runId            (OQ-3: healing's runId is the neutral run id)
 *   stepId      <- String(stepOrder)
 *   pageKey     <- null             (HealEvent carries no page scope today)
 *   occurredAt  <- Date.parse(at)   (heal time, NOT emit time)
 *   payload     <- the HealEvent itself
 *
 * ADR-002 Decision 1: emission failures must never propagate to the run.
 */
import { makeOperationalEnvelope } from '../operationalEnvelopeFactory';
import { defaultOperationalNDJSONSink, type OperationalSink } from '../operationalSink';
import type { OperationalEnvelope } from '../types/operationalEnvelope';
import type { IndexExtractor } from '../index/indexTypes';
import type { HealEvent } from '../../ui/helpers/types';

/** Payload schema version — evolves independently of the envelope version. */
export const HEALING_PRODUCER_VERSION = 1;

/**
 * Healing's secondary index keys (WP-O6). Owned HERE, not by the index: the
 * index core must never learn a payload shape (Payload Authority Law), so when
 * HealEvent evolves this function changes and the index does not.
 * Pure, total, never throws — `null` means "absent for this event".
 */
export const healingIndexExtractor: IndexExtractor = (payload: unknown) => {
  const p = payload as Partial<HealEvent> | null | undefined;
  return { tier: p?.tier ?? null };
};

/**
 * Map a HealEvent onto an OperationalEnvelope. Pure — no I/O, no validation
 * (the sink is the gate). Exported for testing and for the WP-O6 index.
 */
export function toHealingEnvelope(event: HealEvent): OperationalEnvelope<HealEvent> {
  return makeOperationalEnvelope({
    producer:        'healing',
    producerVersion: HEALING_PRODUCER_VERSION,
    locatorId:       event.locatorId,
    // Healing calls it runId; the envelope normalizes every producer's run
    // identity to operationId (OQ-3). Absent -> null, never undefined.
    operationId:     event.runId ?? null,
    // stepOrder is an ordinal, not a stable cross-producer id. It is the only
    // step scope healing has, and within a runId it does identify the step.
    stepId:          String(event.stepOrder),
    pageKey:         null,
    // `at` is stamped in the spec process when the heal occurred. Using the
    // current clock here would record when the RUN FINISHED — attachHealEvents
    // runs after the test completes — and corrupt every downstream latency.
    occurredAt:      Date.parse(event.at),
    payload:         event,
  });
}

/**
 * Emit heal events to the Operational Platform. Fire-and-forget: returns void,
 * never throws, never blocks the run.
 *
 * Called additively from the heal-log boundary. A failure here must cost the
 * engine nothing — an operational-telemetry problem is never a test failure.
 *
 * @param sink injectable for tests; defaults to the production NDJSON sink.
 */
export function emitHealingEvents(
  events: readonly HealEvent[],
  sink: OperationalSink = defaultOperationalNDJSONSink,
): void {
  for (const event of events) {
    try {
      // One envelope per event — the sink is envelope-per-record.
      // `void` the promise: the sink already swallows its own errors, and the
      // engine must not await telemetry. .catch() guards a custom/failing sink
      // so a rejection can never surface as an unhandled rejection in the run.
      void Promise.resolve(sink.emit(toHealingEnvelope(event)))
        .catch(e => console.warn('[healingProducer] emit failed:', (e as Error)?.message));
    } catch (e) {
      // Mapping itself failed (malformed event). Skip it, keep the batch going.
      console.warn('[healingProducer] Failed to map heal event:', (e as Error)?.message);
    }
  }
}
