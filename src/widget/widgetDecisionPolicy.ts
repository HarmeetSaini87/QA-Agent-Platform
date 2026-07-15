export interface WidgetDecisionPolicy {
  /** Minimum providerConfidence required to produce a WidgetModel */
  minConfidenceThreshold: number;
  /** Score gap below which two contributions are considered ambiguous */
  ambiguityMargin:        number;
  /** Score assigned when a semantic detector rule matched (widgetRule set) */
  semanticMatchScore:     number;
  /** Score assigned when matched via direct signal evidence only */
  signalMatchScore:       number;
  /** Score assigned for partial signal match */
  partialSignalScore:     number;
  /** Written into WidgetDecisionMetadata; enables policy-versioned replay */
  policyVersion:          number;
}

export const DEFAULT_WIDGET_DECISION_POLICY: WidgetDecisionPolicy = {
  minConfidenceThreshold: 60,
  ambiguityMargin:        10,
  semanticMatchScore:     95,
  signalMatchScore:       75,
  partialSignalScore:     70,
  policyVersion:          1,
};
