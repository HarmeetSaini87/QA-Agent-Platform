/**
 * widgetAnalyzer — Widget Intelligence pipeline coordinator.
 *
 * Pure function pipeline: WidgetEvidence → WidgetDecisionResult
 * No filesystem, no database, no Playwright, no telemetry, no side effects.
 * The only component permitted to persist is recorderParser.ts (Phase 2B.4).
 *
 * Extension point: append new providers to WIDGET_PROVIDERS. Core code is never modified.
 */

import type { WidgetEvidence }      from './types/widgetEvidence';
import type { WidgetContribution }  from './types/widgetContribution';
import type { WidgetDecisionResult } from './types/widgetDecisionResult';
import { validateContribution }     from './types/widgetContribution';
import { widgetDecisionEngine }     from './widgetDecisionEngine';
import {
  DEFAULT_WIDGET_DECISION_POLICY,
  type WidgetDecisionPolicy,
} from './widgetDecisionPolicy';
import { ToggleProvider }      from './providers/toggleProvider';
import { StarRatingProvider }  from './providers/starRatingProvider';
import { MultiSelectProvider } from './providers/multiSelectProvider';
import { RichTextProvider }    from './providers/richTextProvider';

// ── Provider interface ─────────────────────────────────────────────────────────

export interface WidgetProvider {
  name:     string;
  priority: number;
  /**
   * Pure analysis function. Must not throw. Same input + same provider version = same output.
   * Returns null when this provider has no claim on the evidence.
   */
  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null;
}

// ── Registry ───────────────────────────────────────────────────────────────────
export const WIDGET_PROVIDERS: WidgetProvider[] = [
  ToggleProvider,        // priority 80 — switch, checkbox, radio
  StarRatingProvider,    // priority 80 — star rating widgets
  MultiSelectProvider,   // priority 80 — multi-select listboxes
  RichTextProvider,      // priority 80 — contenteditable editors
  // Phase 2C+: ComboboxProvider, DatePickerProvider, TreeProvider, GridProvider, ...
];

// ── Pipeline entry point ───────────────────────────────────────────────────────

/**
 * Pure function. No side effects.
 * Runs all providers against the evidence, validates each contribution,
 * and returns a WidgetDecisionResult.
 */
export function analyzeWidget(
  evidence:  WidgetEvidence,
  policy:    WidgetDecisionPolicy = DEFAULT_WIDGET_DECISION_POLICY,
  providers: WidgetProvider[]     = WIDGET_PROVIDERS,
): WidgetDecisionResult {

  const contributions: WidgetContribution[] = [];
  const sorted = providers.slice().sort((a, b) => b.priority - a.priority);

  for (const provider of sorted) {
    try {
      const contribution = provider.analyze(evidence, policy);
      if (contribution !== null && validateContribution(contribution)) {
        contributions.push(contribution);
      }
    } catch (_) {
      // Provider failure is isolated — pipeline continues (ADR-001 Law 2)
    }
  }

  return widgetDecisionEngine(contributions, policy);
}
