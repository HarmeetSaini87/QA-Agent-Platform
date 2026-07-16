/**
 * operationalEnvelope.ts — Operational Platform (Bucket A, WP-O1)
 *
 * The canonical operational event contract for the Element Reliability Platform.
 * Implements the FROZEN PR-3 Operational Data Model
 * (docs/reliability/PR-3-OPERATIONAL-DATA-MODEL-DESIGN.md).
 *
 * Design laws honored here:
 *   - Operational Correlation Law: every event correlates through `locatorId`
 *     (the Locator repository is the canonical cross-boundary spine).
 *   - Producers own their payload: a thin common envelope wraps a producer-owned
 *     payload; contexts evolve independently (correlated datasets, NOT one giant
 *     polymorphic object).
 *   - Immutability: envelopes are append-only occurrences (see validator).
 *
 * This module does NOT modify the Reliability Engine. Producers emit envelopes
 * via additive, fire-and-forget calls (WP-O3/O4/O5).
 */

/** Envelope schema version — evolves independently of any producer payload version. */
export const OPERATIONAL_ENVELOPE_VERSION = 1 as const;

/** The three operational producers (PR-3 §2). Discriminator for correlated streams. */
export type OperationalProducer = 'healing' | 'resolver' | 'widget';

/**
 * OperationalEnvelope — the common correlation wrapper around a producer payload.
 * `P` is the producer-owned payload shape (HealingPayload | ResolverPayload | WidgetPayload,
 * defined by their respective producers in later WPs).
 */
export interface OperationalEnvelope<P = unknown> {
  // ── Envelope identity (independent of payload version) ──────────────────────
  envelopeVersion: typeof OPERATIONAL_ENVELOPE_VERSION;
  /** UUID v7 — time-ordered OCCURRENCE identity (OQ-1). NOT a correlation key. */
  eventId:         string;
  producer:        OperationalProducer;
  /** The producer payload's own schema version. */
  producerVersion: number;

  // ── Identity / correlation (Operational Correlation Law) — the join surface ─
  /** UNIVERSAL correlation key. Every producer has it. Mandatory, non-empty. */
  locatorId:       string;
  /**
   * Neutral run/operation id (OQ-3). Normalizes resolver.executionId /
   * healing.runId / future batchId. `null` for record-time producers (widget).
   */
  operationId:     string | null;
  /** Step scope; `null` for record-time producers. */
  stepId:          string | null;
  /** Page scope. */
  pageKey:         string | null;

  // ── Canonical timestamps (PR-3 principle 5) ─────────────────────────────────
  /** epoch ms — when the event occurred. */
  occurredAt:      number;
  /** epoch ms — when durably written (>= occurredAt). May differ from occurredAt. */
  persistedAt:     number;

  // ── Producer-owned payload ──────────────────────────────────────────────────
  payload:         P;
}

/** UUID v7 shape: version nibble = 7, variant bits = 10xx (RFC 9562). */
export const UUID_V7_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
