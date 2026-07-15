import type { WidgetProvider }      from '../widgetAnalyzer';
import type { WidgetEvidence }      from '../types/widgetEvidence';
import type { WidgetContribution }  from '../types/widgetContribution';
import type { WidgetDecisionPolicy } from '../widgetDecisionPolicy';

export const StarRatingProvider: WidgetProvider = {
  name:     'StarRatingProvider',
  priority: 80,

  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null {
    const ariaLabel = (evidence.signals?.['ariaLabel']?.value ?? '') as string;
    const hasRule   = evidence.widgetRule === 'STAR RATING';
    const looksLike = /\d+\s+stars?/i.test(ariaLabel);

    if (!hasRule && !looksLike) return null;

    const maxStarsMatch       = ariaLabel.match(/(\d+)/);
    const maxStars            = maxStarsMatch ? parseInt(maxStarsMatch[1], 10) : null;
    const providerConfidence  = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider:           'StarRatingProvider',
      widgetType:         'star-rating',
      framework:          null,
      providerConfidence,
      capabilities:       ['star-select'],
      interactionHints:   { maxStars },
      reason: `star-rating via aria-label "${ariaLabel}" (confidence ${providerConfidence})`,
    };
  },
};
