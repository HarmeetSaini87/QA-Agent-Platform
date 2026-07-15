/**
 * widgetClassificationEvent.ts — W1.0: Widget Classification Event Contract
 *
 * WidgetClassificationRecordedEvent is the immutable, versioned record emitted
 * once per locator when a widget classification result becomes durable
 * (i.e., after the Locator record has been persisted to the store).
 *
 * ADR-002 governs this schema. Breaking changes require an ADR-002 amendment.
 *
 * Breaking vs. non-breaking:
 *   Non-breaking: adding a new optional field
 *   Breaking:     removing any field, renaming any field,
 *                 changing decisionStatus values, changing classificationVersion alias rule
 *
 * Emission boundary (ADR-002 Decision 1):
 *   This event is emitted ONLY at the persistence boundary, after the Locator
 *   record has been durably written. It must never be emitted from analyzeWidget(),
 *   widgetDecisionEngine(), or any provider.
 *
 * classificationVersion (ADR-002 Decision 2):
 *   Maps directly to WidgetDecisionPolicy.policyVersion in v1.x.
 *   Independent separation requires an explicit ADR-002 amendment.
 */

import type { FrameworkHints } from '../types/widgetEvidence';
import type { WidgetDecisionStatus } from '../types/widgetDecisionResult';

// ── Schema version ─────────────────────────────────────────────────────────────
// Increment when the event schema changes in a breaking way.
// Non-breaking additions (new optional fields) do not require a version bump.
export const WIDGET_EVENT_SCHEMA_VERSION = 1 as const;

// ── WidgetClassificationRecordedEvent ──────────────────────────────────────────

export interface WidgetClassificationRecordedEvent {
  // ── Schema versioning ──────────────────────────────────────────────────────
  eventSchemaVersion:    typeof WIDGET_EVENT_SCHEMA_VERSION;

  // ── Identity ───────────────────────────────────────────────────────────────
  locatorId:             string;
  timestamp:             number;          // Unix ms — set after persistence

  // ── Classification outcome ─────────────────────────────────────────────────
  decisionStatus:        WidgetDecisionStatus;
  widgetType:            string | null;   // null when NO_MATCH / LOW_CONFIDENCE
  provider:              string | null;   // null when NO_MATCH / LOW_CONFIDENCE
  providerConfidence:    number | null;   // null when NO_MATCH / LOW_CONFIDENCE

  // ── Versioning (ADR-002 Decision 2) ───────────────────────────────────────
  widgetModelVersion:    number;          // WIDGET_MODEL_VERSION constant
  classificationVersion: number;          // = WidgetDecisionPolicy.policyVersion

  // ── Evidence summary (critical for NO_MATCH analysis) ─────────────────────
  // matchedDetectors:   signals present but no provider claimed them
  //   []  → no signals → entirely new/unknown UI pattern
  //   [x] → signals present → provider gap (most actionable for Phase 2C)
  matchedDetectors:      string[];
  // topFrameworkHint:   distinguishes "unknown widget" from "known framework, missing provider"
  topFrameworkHint:      string | null;

  // ── Framework context ──────────────────────────────────────────────────────
  frameworkHints:        FrameworkHints;
}

// ── Event validation ───────────────────────────────────────────────────────────

/**
 * Validates a WidgetClassificationRecordedEvent against ADR-002 contract.
 * Returns true if the event is structurally valid.
 *
 * Used by WidgetClassificationEmitter before handing off to the sink.
 * An invalid event is dropped (not persisted) and logged as a warning.
 */
export function validateWidgetEvent(e: WidgetClassificationRecordedEvent): boolean {
  if (!e.locatorId || typeof e.locatorId !== 'string') return false;
  if (typeof e.timestamp !== 'number' || e.timestamp <= 0)  return false;
  if (!['CLASSIFIED', 'AMBIGUOUS', 'LOW_CONFIDENCE', 'NO_MATCH'].includes(e.decisionStatus)) return false;
  if (typeof e.widgetModelVersion    !== 'number' || e.widgetModelVersion    < 1) return false;
  if (typeof e.classificationVersion !== 'number' || e.classificationVersion < 1) return false;
  if (!Array.isArray(e.matchedDetectors)) return false;
  if (e.eventSchemaVersion !== WIDGET_EVENT_SCHEMA_VERSION) return false;

  // CLASSIFIED events must have widgetType and provider
  if (e.decisionStatus === 'CLASSIFIED') {
    if (!e.widgetType || !e.provider) return false;
    if (typeof e.providerConfidence !== 'number') return false;
  }

  return true;
}
