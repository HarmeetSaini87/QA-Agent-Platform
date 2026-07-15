import type { WidgetContribution }  from './types/widgetContribution';
import type { WidgetDecisionPolicy } from './widgetDecisionPolicy';
import type { WidgetDecisionResult } from './types/widgetDecisionResult';
import type { WidgetDecisionMetadata, WidgetModel } from './types/widgetModel';
import { WIDGET_MODEL_VERSION } from './types/widgetModel';

/**
 * Pure function — no side effects.
 * Selects the winning WidgetContribution and returns a WidgetDecisionResult.
 * All contributions are preserved in the result for explainability.
 */
export function widgetDecisionEngine(
  contributions: WidgetContribution[],
  policy:        WidgetDecisionPolicy,
): WidgetDecisionResult {

  if (contributions.length === 0) {
    return {
      status:        'NO_MATCH',
      winner:        null,
      reason:        'No provider returned a valid contribution',
      contributions: [],
      ambiguityGap:  null,
    };
  }

  // Stable descending sort: ties preserve registry insertion order
  const ranked   = [...contributions].sort((a, b) => b.providerConfidence - a.providerConfidence);
  const winner   = ranked[0];
  const runnerUp = ranked[1] ?? null;
  const gap      = runnerUp !== null ? winner.providerConfidence - runnerUp.providerConfidence : null;

  const metadata: WidgetDecisionMetadata = {
    candidateCount: contributions.length,
    ambiguityGap:   gap,
    policyVersion:  policy.policyVersion,
    decisionReason: '',
  };

  if (winner.providerConfidence < policy.minConfidenceThreshold) {
    metadata.decisionReason =
      `Winner score ${winner.providerConfidence} below threshold ${policy.minConfidenceThreshold}`;
    return {
      status:        'LOW_CONFIDENCE',
      winner:        null,
      reason:        metadata.decisionReason,
      contributions,
      ambiguityGap:  gap,
    };
  }

  const isAmbiguous = gap !== null && gap < policy.ambiguityMargin;
  const status      = isAmbiguous ? 'AMBIGUOUS' : 'CLASSIFIED';

  metadata.decisionReason = isAmbiguous
    ? `${winner.provider} won (score ${winner.providerConfidence}) but gap to runner-up is ${gap} — below ambiguity margin ${policy.ambiguityMargin}`
    : `${winner.provider} classified as ${winner.widgetType} (score ${winner.providerConfidence})`;

  const model: WidgetModel = {
    modelVersion:       WIDGET_MODEL_VERSION,
    widgetType:         winner.widgetType,
    framework:          winner.framework,
    winningProvider:    winner.provider,
    providerConfidence: winner.providerConfidence,
    capabilities:       winner.capabilities,
    interactionHints:   winner.interactionHints,
    allContributions:   contributions,
    decisionMetadata:   metadata,
  };

  return {
    status,
    winner:        model,
    reason:        metadata.decisionReason,
    contributions,
    ambiguityGap:  gap,
  };
}
