import type { WidgetContribution } from './widgetContribution';
import type { WidgetModel }        from './widgetModel';

export type WidgetDecisionStatus =
  | 'CLASSIFIED'      // winner above minConfidenceThreshold
  | 'AMBIGUOUS'       // winner found but gap < ambiguityMargin
  | 'LOW_CONFIDENCE'  // winner found but score < minConfidenceThreshold
  | 'NO_MATCH';       // no valid contribution returned

export interface WidgetDecisionResult {
  status:        WidgetDecisionStatus;
  /** Populated when status is CLASSIFIED or AMBIGUOUS */
  winner:        WidgetModel | null;
  reason:        string;
  contributions: WidgetContribution[];
  /** Score gap between top 2 contributions; null when < 2 contributions */
  ambiguityGap:  number | null;
}
