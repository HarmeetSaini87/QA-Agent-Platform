/**
 * operationalEnvelopeFactory.ts — Operational Platform (Bucket A, WP-O2.5)
 *
 * The ONE canonical way to construct an OperationalEnvelope.
 *
 * Producers know their correlation identity and their payload. They should not
 * also have to know that the envelope version is 1, that `eventId` must be UUID
 * v7 rather than the `crypto.randomUUID()` every other module reaches for, or
 * that `persistedAt` is stamped at the persistence boundary. Three producers
 * hand-rolling those three fields is three chances to drift — this factory is
 * the "one canonical producer per concept" rule applied to envelope construction
 * (WP-O3/O4/O5 all call it).
 *
 * It is a CONSTRUCTOR, not a gate. It does not validate: garbage in stays
 * invalid, and NDJSONOperationalSink is what refuses to write it. Keeping
 * construction and validation separate means the validator stays the single
 * dataset-acceptance authority (WP-O1).
 */
import { uuidV7 } from './uuidV7';
import {
  OPERATIONAL_ENVELOPE_VERSION,
  type OperationalEnvelope,
  type OperationalProducer,
} from './types/operationalEnvelope';

/** What a producer supplies: correlation identity + payload. The rest is stamped. */
export interface OperationalEnvelopeInput<P = unknown> {
  producer:        OperationalProducer;
  producerVersion: number;
  /** Mandatory — Operational Correlation Law. */
  locatorId:       string;
  /** Neutral run/operation id (OQ-3). `null` for record-time producers. */
  operationId:     string | null;
  stepId:          string | null;
  pageKey:         string | null;
  /** epoch ms — when the event occurred (producer's clock). */
  occurredAt:      number;
  payload:         P;
}

/**
 * Build an envelope, stamping `envelopeVersion`, `eventId` (UUID v7) and
 * `persistedAt`. The payload is held by reference — producer data is never
 * cloned or rewritten (PR-3: producers own their payload).
 */
export function makeOperationalEnvelope<P>(input: OperationalEnvelopeInput<P>): OperationalEnvelope<P> {
  // persistedAt is clamped to never precede occurredAt. The two timestamps come
  // from DIFFERENT clocks — occurredAt from the spec process, persistedAt from
  // the server — so a server running behind would otherwise mint envelopes that
  // fail the validator's `persistedAt >= occurredAt` rule and get silently
  // dropped at the sink. Clock skew must not become data loss; when the clocks
  // disagree, trust the occurrence.
  const persistedAt = Math.max(Date.now(), input.occurredAt);

  return {
    envelopeVersion: OPERATIONAL_ENVELOPE_VERSION,
    eventId:         uuidV7(),
    producer:        input.producer,
    producerVersion: input.producerVersion,
    locatorId:       input.locatorId,
    operationId:     input.operationId,
    stepId:          input.stepId,
    pageKey:         input.pageKey,
    occurredAt:      input.occurredAt,
    persistedAt,
    payload:         input.payload,
  };
}
