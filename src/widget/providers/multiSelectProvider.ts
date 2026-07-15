import type { WidgetProvider }      from '../widgetAnalyzer';
import type { WidgetEvidence }      from '../types/widgetEvidence';
import type { WidgetContribution }  from '../types/widgetContribution';
import type { WidgetDecisionPolicy } from '../widgetDecisionPolicy';

export const MultiSelectProvider: WidgetProvider = {
  name:     'MultiSelectProvider',
  priority: 80,

  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null {
    const role            = evidence.signals?.['role']?.value as string | undefined;
    const multiselectable = evidence.signals?.['ariaMultiselectable']?.value as string | undefined;
    const hasRule         = evidence.widgetRule === 'MULTISELECT';
    const bySignal        = role === 'listbox' && multiselectable === 'true';

    if (!hasRule && !bySignal) return null;

    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider:           'MultiSelectProvider',
      widgetType:         'multi-select',
      framework:          null,
      providerConfidence,
      capabilities:       ['select', 'deselect', 'select-multiple', 'clear-all'],
      interactionHints:   {},
      reason: `multi-select via ${hasRule ? 'MULTISELECT semantic detector' : 'role=listbox + aria-multiselectable'} (confidence ${providerConfidence})`,
    };
  },
};
