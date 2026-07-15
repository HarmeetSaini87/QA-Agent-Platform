/**
 * widgetClassificationEmitter.ts — W1.0: Widget Classification Emitter
 *
 * WidgetClassificationEmitter is the boundary component between the recorder
 * persistence path and the Widget Intelligence telemetry platform.
 *
 * ADR-002 governs the emission contract:
 *   - emit() is synchronous and fire-and-forget
 *   - Sink failures must never propagate to the recorder
 *   - Events are emitted ONLY after the Locator record has been durably persisted
 *   - The emitter must never be called from analyzeWidget() or any provider
 *
 * Lifecycle (ADR-002 Decision 1):
 *   recorderParser.ts
 *     → persist(locator)           ← durable state transition
 *     → emitter.emit(locatorId, widgetResult, widgetEvidence)   ← boundary
 *       → validateWidgetEvent()    ← contract guard
 *       → sink.persist(event)      ← fire-and-forget
 *
 * classificationVersion (ADR-002 Decision 2):
 *   Set to WidgetDecisionPolicy.policyVersion at construction time.
 *   This ensures every event in a recording session is traceable to the
 *   exact policy version that produced the classification.
 *
 * NOT YET WIRED: This emitter is not connected to recorderParser.ts.
 * Sprint 2 (after W0 Track 3) wires the emitter after the persistence boundary.
 */

import { WIDGET_MODEL_VERSION }                        from '../types/widgetModel';
import { DEFAULT_WIDGET_DECISION_POLICY }               from '../widgetDecisionPolicy';
import {
  WIDGET_EVENT_SCHEMA_VERSION,
  validateWidgetEvent,
  type WidgetClassificationRecordedEvent,
}                                                       from './widgetClassificationEvent';
import {
  defaultWidgetNDJSONSink,
  type WidgetTelemetrySink,
}                                                       from './widgetTelemetrySink';
import type { WidgetDecisionResult }                    from '../types/widgetDecisionResult';
import type { WidgetEvidence }                          from '../types/widgetEvidence';

// ── WidgetClassificationEmitter ────────────────────────────────────────────────

export interface WidgetClassificationEmitterOptions {
  /** Sink to write to. Defaults to the production NDJSONWidgetSink. */
  sink?:                  WidgetTelemetrySink;
  /**
   * classificationVersion — maps to WidgetDecisionPolicy.policyVersion (ADR-002 Decision 2).
   * Defaults to DEFAULT_WIDGET_DECISION_POLICY.policyVersion.
   */
  classificationVersion?: number;
}

export class WidgetClassificationEmitter {
  private readonly sink:                  WidgetTelemetrySink;
  private readonly classificationVersion: number;

  constructor(opts: WidgetClassificationEmitterOptions = {}) {
    this.sink                  = opts.sink                  ?? defaultWidgetNDJSONSink;
    this.classificationVersion = opts.classificationVersion ?? DEFAULT_WIDGET_DECISION_POLICY.policyVersion;
  }

  /**
   * Emits a WidgetClassificationRecordedEvent for a durable persistence event.
   *
   * Synchronous and fire-and-forget. Must be called ONLY after the Locator
   * record has been persisted (ADR-002 Decision 1).
   *
   * @param locatorId  — the ID of the newly persisted Locator record
   * @param result     — the WidgetDecisionResult from analyzeWidget()
   * @param evidence   — the WidgetEvidence that produced the result
   */
  emit(
    locatorId: string,
    result:    WidgetDecisionResult,
    evidence:  WidgetEvidence,
  ): void {
    const event = this._buildEvent(locatorId, result, evidence);

    if (!validateWidgetEvent(event)) {
      console.warn('[WidgetClassificationEmitter] Invalid event dropped:', locatorId, result.status);
      return;
    }

    // Fire-and-forget — sink failures must never surface to the recorder
    this.sink.persist(event).catch(e => {
      console.warn('[WidgetClassificationEmitter] Sink error:', (e as Error).message);
    });
  }

  private _buildEvent(
    locatorId: string,
    result:    WidgetDecisionResult,
    evidence:  WidgetEvidence,
  ): WidgetClassificationRecordedEvent {
    const winner = result.winner;

    // Derive topFrameworkHint from frameworkHints — pick the first non-null hint
    const topFrameworkHint = this._topFrameworkHint(evidence);

    return {
      eventSchemaVersion:    WIDGET_EVENT_SCHEMA_VERSION,
      locatorId,
      timestamp:             Date.now(),

      decisionStatus:        result.status,
      widgetType:            winner?.widgetType            ?? null,
      provider:              winner?.winningProvider       ?? null,
      providerConfidence:    winner?.providerConfidence    ?? null,

      widgetModelVersion:    WIDGET_MODEL_VERSION,
      classificationVersion: this.classificationVersion,

      matchedDetectors:      evidence.matchedDetectors,
      topFrameworkHint,
      frameworkHints:        evidence.frameworkHints,
    };
  }

  private _topFrameworkHint(evidence: WidgetEvidence): string | null {
    const h = evidence.frameworkHints;
    if (!h) return null;
    // Priority order: most specific first
    if (h.componentName) return h.componentName;
    if (h.library)       return h.library;
    if (h.cssFramework)  return h.cssFramework;
    return null;
  }
}

// ── Default singleton emitter ──────────────────────────────────────────────────
// Production path. Test code should construct its own WidgetClassificationEmitter
// with a MemoryWidgetSink injected.
export const defaultWidgetEmitter = new WidgetClassificationEmitter();
