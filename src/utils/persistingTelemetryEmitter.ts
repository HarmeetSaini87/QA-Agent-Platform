/**
 * persistingTelemetryEmitter.ts — Phase 5A: Telemetry Persistence Emitter
 *
 * PersistingTelemetryEmitter sits at the boundary between two bounded contexts:
 *
 *   RUNTIME (Execution Platform)         ANALYTICAL (Telemetry Platform)
 *   ───────────────────────────          ──────────────────────────────
 *   ResolutionTelemetry                  ResolutionEvent
 *   (operational, ephemeral)             (persisted, versioned, queryable)
 *
 * This class:
 *   1. Implements TelemetryEmitter (same interface used by ConsoleTelemetryEmitter)
 *   2. Transforms ResolutionTelemetry → ResolutionEvent (adds versions, session context)
 *   3. Delegates persistence to a TelemetrySink (NDJSONSink, MemorySink, future sinks)
 *
 * sessionId and executionId are injected at construction time — they represent
 * the test run context, not individual step context. One emitter per test run.
 *
 * resolverVersion and policy version strings are stamped on every event so
 * telemetry from before and after a policy change can be compared without guessing.
 */

import type { ResolutionTelemetry, ResolutionEvent } from '../data/types';
import       { EVENT_SCHEMA_VERSION }                from '../data/types';
import type { TelemetryEmitter }                     from './resolutionCoordinator';
import type { TelemetrySink }                        from './telemetrySink';
import       { defaultNDJSONSink }                   from './telemetrySink';
import       { emitResolverEvents }                  from '../operational/producers/resolverProducer';

// ── Version constants ──────────────────────────────────────────────────────────
// Increment these when the resolver logic or default policies change.
// Phase 6 (Adaptive Policies) will make these dynamic; for now they are frozen.

export const RESOLVER_VERSION         = '1.0.0';
export const DEFAULT_DECISION_POLICY_VERSION = 'DefaultDecisionPolicy@1';
export const DEFAULT_SCORE_POLICY_VERSION    = 'DefaultScorePolicy@1';

// ── PersistingTelemetryEmitter ─────────────────────────────────────────────────

export interface PersistingEmitterOptions {
  /** Identifies this test run session — groups all events together in analytics */
  sessionId:             string;
  /** Optional suite run ID from the test runner (e.g. run UUID stored in run history) */
  executionId?:          string;
  /** Override if using a non-default decision policy version */
  decisionPolicyVersion?: string;
  /** Override if using a non-default score policy version */
  scorePolicyVersion?:    string;
  /** Sink to write to. Defaults to the production NDJSONSink. */
  sink?:                  TelemetrySink;
}

export class PersistingTelemetryEmitter implements TelemetryEmitter {
  private readonly sessionId:             string;
  private readonly executionId:           string | null;
  private readonly decisionPolicyVersion: string;
  private readonly scorePolicyVersion:    string;
  private readonly sink:                  TelemetrySink;

  constructor(opts: PersistingEmitterOptions) {
    this.sessionId             = opts.sessionId;
    this.executionId           = opts.executionId ?? null;
    this.decisionPolicyVersion = opts.decisionPolicyVersion ?? DEFAULT_DECISION_POLICY_VERSION;
    this.scorePolicyVersion    = opts.scorePolicyVersion    ?? DEFAULT_SCORE_POLICY_VERSION;
    this.sink                  = opts.sink                  ?? defaultNDJSONSink;
  }

  // TelemetryEmitter.emit() is synchronous (coordinator must not await it).
  // Persistence is fire-and-forget: errors are swallowed inside the sink.
  emit(telemetry: ResolutionTelemetry): void {
    const event = this._transform(telemetry);
    // Fire-and-forget — never propagate sink failures to the test runner
    this.sink.persist(event).catch(e => {
      console.warn('[PersistingTelemetryEmitter] Sink error:', (e as Error).message);
    });
    // Operational Platform (WP-O4): additive fire-and-forget emit at this same
    // persistence boundary. Wraps the SAME ResolutionEvent in the frozen PR-3
    // envelope for cross-producer correlation; all mapping lives in the
    // operational context. Returns void and never throws (ADR-002). The
    // resolver's own telemetry stream above is unaffected and remains its
    // record — this duplicates, it does not divert.
    emitResolverEvents([event]);
  }

  private _transform(t: ResolutionTelemetry): ResolutionEvent {
    return {
      // Identity
      timestamp:             Date.now(),
      sessionId:             this.sessionId,
      executionId:           this.executionId,

      // Version — enables comparison across policy revisions
      eventSchemaVersion:    EVENT_SCHEMA_VERSION,
      resolverVersion:       RESOLVER_VERSION,
      decisionPolicyVersion: this.decisionPolicyVersion,
      scorePolicyVersion:    this.scorePolicyVersion,

      // Step context
      stepId:                t.stepId,
      locatorId:             t.locatorId,
      pageKey:               t.pageKey,

      // Decision outcome
      decision:              t.status,
      winnerSource:          t.winnerSource,
      candidateCount:        t.candidateCount,
      topScore:              t.score,
      ambiguityGap:          t.ambiguityGap,
      recoveryStrategy:      t.recoveryUsed,

      // Performance
      durationMs:            t.durationMs,

      // Evidence detail
      providerContributions: t.providerContributions,

      // Shadow Mode — present only when mode === 'Shadow'; null otherwise
      shadowComparison: t.shadowComparison ?? null,
    };
  }
}
