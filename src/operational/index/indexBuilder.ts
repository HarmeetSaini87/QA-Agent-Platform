/**
 * indexBuilder.ts — Operational Platform (Bucket A, WP-O6)
 *
 * Builds an OperationalIndex from operational envelopes.
 *
 * DERIVED ARTIFACT LAW: building never touches the streams. Input events are
 * stored BY REFERENCE and never rewritten — the payload stays authoritative and
 * byte-identical to what the producer emitted (Payload Authority Law). The index
 * adds lookup structure around the events; it does not adapt them.
 */
import type { OperationalProducer } from '../types/operationalEnvelope';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';
import { OperationalIndex, extractSecondaryKeys, secondaryBucketKey } from './operationalIndex';
import type { IndexedEvent, OperationalIndexStats } from './indexTypes';

function push<K>(map: Map<K, IndexedEvent[]>, key: K, e: IndexedEvent): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(e);
  else map.set(key, [e]);
}

/**
 * Build the index.
 *
 * @param events envelopes, in any order — streams are per-producer and per-day,
 *               so a cross-stream read arrives interleaved and unsorted.
 * @param opts.validate run the WP-O1 contract gate on each event (default true).
 *               The sink already gates on write, but an index may be built from
 *               files edited, restored or copied outside that path.
 */
export function buildOperationalIndex(
  events: readonly IndexedEvent[],
  opts: { validate?: boolean } = {},
): OperationalIndex {
  const validate = opts.validate !== false;

  const ordered:     IndexedEvent[] = [];
  const byEventId   = new Map<string, IndexedEvent>();
  const byLocator   = new Map<string, IndexedEvent[]>();
  const byOperation = new Map<string, IndexedEvent[]>();
  const byProducer  = new Map<OperationalProducer, IndexedEvent[]>();
  const byPage      = new Map<string, IndexedEvent[]>();
  const byStep      = new Map<string, IndexedEvent[]>();
  const bySecondary = new Map<string, IndexedEvent[]>();

  let duplicatesDropped = 0;
  let invalidDropped    = 0;

  for (const e of events) {
    if (validate && !validateOperationalEnvelope(e).valid) { invalidDropped++; continue; }

    // eventId is the OCCURRENCE identity (UUID v7, OQ-1). Seeing one twice means
    // the same occurrence was ingested twice — a re-read file, an overlapping
    // range, a restored backup. Keep the first; a duplicate is not a new event.
    if (byEventId.has(e.eventId)) { duplicatesDropped++; continue; }
    byEventId.set(e.eventId, e);

    ordered.push(e);
    push(byLocator, e.locatorId, e);                       // mandatory — the spine
    push(byProducer, e.producer, e);
    if (e.operationId !== null) push(byOperation, e.operationId, e);
    if (e.pageKey     !== null) push(byPage,      e.pageKey,     e);
    if (e.stepId      !== null) push(byStep,      e.stepId,      e);

    // Secondary keys come from producer-owned extractors. A null value means
    // "absent for this event" — indexing it would create a bucket that answers
    // a question nobody asked.
    for (const [field, value] of Object.entries(extractSecondaryKeys(e))) {
      if (typeof value === 'string' && value !== '') {
        push(bySecondary, secondaryBucketKey(field, value), e);
      }
    }
  }

  // Chronological by occurredAt (the Partitioning Law's ordering key, and OQ-3's
  // cross-stream ordering key). eventId breaks ties: UUID v7 is time-ordered, so
  // the tiebreak stays meaningful rather than arbitrary, and the build is
  // deterministic for identical input regardless of read order.
  const byTime = (a: IndexedEvent, b: IndexedEvent): number =>
    a.occurredAt - b.occurredAt || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);

  ordered.sort(byTime);
  for (const bucket of byLocator.values())   bucket.sort(byTime);
  for (const bucket of byOperation.values()) bucket.sort(byTime);
  for (const bucket of byProducer.values())  bucket.sort(byTime);
  for (const bucket of byPage.values())      bucket.sort(byTime);
  for (const bucket of byStep.values())      bucket.sort(byTime);
  for (const bucket of bySecondary.values()) bucket.sort(byTime);

  const stats: OperationalIndexStats = {
    totalEvents:       ordered.length,
    duplicatesDropped,
    invalidDropped,
    byProducer: {
      healing:  byProducer.get('healing')?.length  ?? 0,
      resolver: byProducer.get('resolver')?.length ?? 0,
      widget:   byProducer.get('widget')?.length   ?? 0,
    },
    earliestMs: ordered.length ? ordered[0].occurredAt : null,
    latestMs:   ordered.length ? ordered[ordered.length - 1].occurredAt : null,
  };

  return new OperationalIndex({
    ordered, byEventId, byLocator, byOperation, byProducer, byPage, byStep, bySecondary, stats,
  });
}
