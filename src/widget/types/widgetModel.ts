import type { WidgetContribution } from './widgetContribution';

export const WIDGET_MODEL_VERSION = 1 as const;

export interface WidgetDecisionMetadata {
  candidateCount: number;
  /** Score gap between winner and runner-up; null when < 2 contributions */
  ambiguityGap:   number | null;
  policyVersion:  number;
  decisionReason: string;
}

export interface WidgetModel {
  modelVersion:       typeof WIDGET_MODEL_VERSION;
  widgetType:         string;
  framework:          string | null;
  winningProvider:    string;
  providerConfidence: number;
  capabilities:       string[];
  /** Provider-owned opaque metadata. No consumer outside the owning provider may depend on structure. */
  interactionHints:   Record<string, unknown>;
  /** All valid contributions from this run — preserved for explainability */
  allContributions:   WidgetContribution[];
  decisionMetadata:   WidgetDecisionMetadata;
}
