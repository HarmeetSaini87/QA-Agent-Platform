import type { WidgetProvider }      from '../widgetAnalyzer';
import type { WidgetEvidence }      from '../types/widgetEvidence';
import type { WidgetContribution }  from '../types/widgetContribution';
import type { WidgetDecisionPolicy } from '../widgetDecisionPolicy';

export const ToggleProvider: WidgetProvider = {
  name:     'ToggleProvider',
  priority: 80,

  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null {
    const role = evidence.signals?.['role']?.value as string | undefined;
    const tag  = evidence.signals?.['tagName']?.value as string | undefined;
    const type = evidence.signals?.['inputType']?.value as string | undefined;

    const isSwitch   = role === 'switch';
    const isCheckbox = (tag === 'input' && type === 'checkbox') || role === 'checkbox';
    const isRadio    = (tag === 'input' && type === 'radio')    || role === 'radio';
    const hasRule    = evidence.widgetRule === 'TOGGLE';

    if (!isSwitch && !isCheckbox && !isRadio && !hasRule) return null;

    const widgetType         = isSwitch ? 'switch' : isRadio ? 'radio' : 'checkbox';
    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider:           'ToggleProvider',
      widgetType,
      framework:          null,
      providerConfidence,
      capabilities:       ['toggle', 'check', 'uncheck'],
      interactionHints:   {},
      reason: `${widgetType} via ${hasRule ? 'TOGGLE semantic detector' : 'ARIA/DOM signals'} (confidence ${providerConfidence})`,
    };
  },
};
