import type { WidgetProvider }      from '../widgetAnalyzer';
import type { WidgetEvidence }      from '../types/widgetEvidence';
import type { WidgetContribution }  from '../types/widgetContribution';
import type { WidgetDecisionPolicy } from '../widgetDecisionPolicy';

const EDITOR_CLASS_MAP: Record<string, string> = {
  'ql-editor':    'quill',
  'ProseMirror':  'tiptap',
  'cke_editable': 'ckeditor',
  'fr-element':   'froala',
};

export const RichTextProvider: WidgetProvider = {
  name:     'RichTextProvider',
  priority: 80,

  analyze(evidence: WidgetEvidence, policy: WidgetDecisionPolicy): WidgetContribution | null {
    const hasRule     = evidence.widgetRule === 'RICH TEXT';
    const classTokens = (evidence.signals?.['classTokens']?.value ?? []) as string[];
    const bySignal    = classTokens.some(c => c in EDITOR_CLASS_MAP);

    if (!hasRule && !bySignal) return null;

    const framework          = classTokens.map(c => EDITOR_CLASS_MAP[c]).find(Boolean) ?? null;
    const providerConfidence = hasRule ? policy.semanticMatchScore : policy.signalMatchScore;

    return {
      provider:           'RichTextProvider',
      widgetType:         'rich-text',
      framework,
      providerConfidence,
      capabilities:       ['type', 'clear', 'format'],
      interactionHints:   {},
      reason: `rich-text${framework ? ` (${framework})` : ''} via ${hasRule ? 'RICH TEXT semantic detector' : 'editor class signals'} (confidence ${providerConfidence})`,
    };
  },
};
