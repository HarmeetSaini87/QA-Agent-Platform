/**
 * indexTypes.ts — Operational Platform (Bucket A, WP-O6)
 *
 * Contracts for the Operational Index — the reserved layer from PR-3 §8b:
 *
 *   Locator -> Operational Events (3 streams) -> [ Operational Index ] -> Analytics
 *
 * DERIVED ARTIFACT LAW (frozen 2026-07-16): the index is always rebuildable from
 * the NDJSON streams alone and is never the source of truth. It may be deleted
 * and reconstructed with no loss. Nothing may write operational state that exists
 * only here.
 *
 * The index does exactly four things: load, correlate, build, query. It never
 * modifies streams, rewrites events, or aggregates analytics (that is WP-O7).
 */
import type { OperationalEnvelope, OperationalProducer } from '../types/operationalEnvelope';

/** An indexed record is just the envelope — stored by reference, never rewritten. */
export type IndexedEvent = OperationalEnvelope;

/** Inclusive-start, exclusive-end epoch-ms window. */
export interface TimeRange {
  fromMs: number;   // inclusive
  toMs:   number;   // exclusive
}

/**
 * Producer-owned extractor for secondary index keys.
 *
 * PAYLOAD AUTHORITY LAW: the index core must not know any payload shape. Primary
 * keys all live on the envelope, but useful secondary keys (healing `tier`,
 * resolver `decision`, widget `framework`) live inside producer-owned payloads.
 * Rather than teach the index three schemas — which would break it every time a
 * producer evolves, and would contradict RP-505 (unknown fields survive) — each
 * producer registers an extractor declaring only its own indexable fields.
 *
 * Contract: pure, total, and must never throw. Return `null` for a field that is
 * absent; the index treats null as "not indexed under this key".
 */
export type IndexExtractor = (payload: unknown) => Record<string, string | null>;

/** What was built, for diagnostics and the read-only rebuild story. */
export interface OperationalIndexStats {
  totalEvents:      number;
  /** Events rejected as duplicates (same eventId seen twice). */
  duplicatesDropped: number;
  /** Events rejected because they failed the WP-O1 envelope contract. */
  invalidDropped:   number;
  byProducer:       Record<OperationalProducer, number>;
  /** Earliest / latest occurredAt across indexed events; null when empty. */
  earliestMs:       number | null;
  latestMs:         number | null;
}

/** Options for loading events off the NDJSON streams. */
export interface LoadOptions {
  /** Restrict to these producers. Defaults to all three. */
  producers?: readonly OperationalProducer[];
  /** Restrict to events whose occurredAt falls in this window. */
  range?:     TimeRange;
}

/** What a stream load produced, including what it refused. */
export interface LoadResult {
  events:        IndexedEvent[];
  /** Lines that were not parseable JSON — a truncated final write, typically. */
  malformedLines: number;
  /** Parsed records that failed the WP-O1 envelope contract. */
  invalidRecords: number;
  filesRead:     number;
}
