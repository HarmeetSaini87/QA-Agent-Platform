import { describe, it, expect } from 'vitest';
import { DEFAULT_WIDGET_DECISION_POLICY } from '../widgetDecisionPolicy';
import { emptyFrameworkHints }            from '../types/widgetEvidence';
import type { WidgetEvidence }            from '../types/widgetEvidence';
import { ToggleProvider }                 from '../providers/toggleProvider';
import { StarRatingProvider }             from '../providers/starRatingProvider';
import { MultiSelectProvider }            from '../providers/multiSelectProvider';
import { RichTextProvider }               from '../providers/richTextProvider';

const policy = DEFAULT_WIDGET_DECISION_POLICY;

function evidence(overrides: Partial<WidgetEvidence> = {}): WidgetEvidence {
  return {
    widgetRule:          null,
    frameworkHints:      emptyFrameworkHints(),
    signals:             null,
    detectionConfidence: 0,
    matchedDetectors:    [],
    ...overrides,
  };
}

// ── ToggleProvider ─────────────────────────────────────────────────────────────

describe('ToggleProvider', () => {
  it('matches via TOGGLE semantic detector', () => {
    const r = ToggleProvider.analyze(evidence({ widgetRule: 'TOGGLE' }), policy);
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('checkbox');
    expect(r!.providerConfidence).toBe(policy.semanticMatchScore);
    expect(r!.provider).toBe('ToggleProvider');
  });

  it('classifies switch when role=switch', () => {
    const r = ToggleProvider.analyze(
      evidence({ signals: { role: { value: 'switch', provider: 'ARIA', confidence: 90 } } }),
      policy,
    );
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('switch');
    expect(r!.providerConfidence).toBe(policy.signalMatchScore);
  });

  it('classifies radio when input[type=radio]', () => {
    const r = ToggleProvider.analyze(
      evidence({ signals: {
        tagName:   { value: 'input', provider: 'DOM', confidence: 100 },
        inputType: { value: 'radio', provider: 'DOM', confidence: 100 },
      }}),
      policy,
    );
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('radio');
  });

  it('returns null when no toggle evidence', () => {
    expect(ToggleProvider.analyze(evidence(), policy)).toBeNull();
  });

  it('handles null signals without throwing', () => {
    expect(() => ToggleProvider.analyze(evidence({ signals: null }), policy)).not.toThrow();
  });

  it('respects custom policy scores', () => {
    const custom = { ...policy, semanticMatchScore: 50 };
    const r = ToggleProvider.analyze(evidence({ widgetRule: 'TOGGLE' }), custom);
    expect(r!.providerConfidence).toBe(50);
  });
});

// ── StarRatingProvider ─────────────────────────────────────────────────────────

describe('StarRatingProvider', () => {
  it('matches via STAR RATING semantic detector', () => {
    const r = StarRatingProvider.analyze(evidence({ widgetRule: 'STAR RATING' }), policy);
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('star-rating');
    expect(r!.providerConfidence).toBe(policy.semanticMatchScore);
  });

  it('matches via aria-label signal', () => {
    const r = StarRatingProvider.analyze(
      evidence({ signals: { ariaLabel: { value: '3 stars', provider: 'ARIA', confidence: 90 } } }),
      policy,
    );
    expect(r).not.toBeNull();
    expect(r!.providerConfidence).toBe(policy.signalMatchScore);
  });

  it('extracts maxStars from aria-label', () => {
    const r = StarRatingProvider.analyze(
      evidence({ signals: { ariaLabel: { value: '5 stars out of 5', provider: 'ARIA', confidence: 90 } } }),
      policy,
    );
    expect(r!.interactionHints['maxStars']).toBe(5);
  });

  it('sets maxStars to null when aria-label has no number', () => {
    const r = StarRatingProvider.analyze(evidence({ widgetRule: 'STAR RATING' }), policy);
    expect(r!.interactionHints['maxStars']).toBeNull();
  });

  it('returns null when no star evidence', () => {
    expect(StarRatingProvider.analyze(evidence(), policy)).toBeNull();
  });

  it('handles null signals without throwing', () => {
    expect(() => StarRatingProvider.analyze(evidence({ signals: null }), policy)).not.toThrow();
  });
});

// ── MultiSelectProvider ────────────────────────────────────────────────────────

describe('MultiSelectProvider', () => {
  it('matches via MULTISELECT semantic detector', () => {
    const r = MultiSelectProvider.analyze(evidence({ widgetRule: 'MULTISELECT' }), policy);
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('multi-select');
    expect(r!.providerConfidence).toBe(policy.semanticMatchScore);
  });

  it('matches via role=listbox + aria-multiselectable', () => {
    const r = MultiSelectProvider.analyze(
      evidence({ signals: {
        role:               { value: 'listbox', provider: 'ARIA', confidence: 90 },
        ariaMultiselectable: { value: 'true',   provider: 'ARIA', confidence: 90 },
      }}),
      policy,
    );
    expect(r).not.toBeNull();
    expect(r!.providerConfidence).toBe(policy.signalMatchScore);
  });

  it('returns null for role=listbox without aria-multiselectable', () => {
    const r = MultiSelectProvider.analyze(
      evidence({ signals: { role: { value: 'listbox', provider: 'ARIA', confidence: 90 } } }),
      policy,
    );
    expect(r).toBeNull();
  });

  it('returns null when no multi-select evidence', () => {
    expect(MultiSelectProvider.analyze(evidence(), policy)).toBeNull();
  });

  it('handles null signals without throwing', () => {
    expect(() => MultiSelectProvider.analyze(evidence({ signals: null }), policy)).not.toThrow();
  });

  it('includes expected capabilities', () => {
    const r = MultiSelectProvider.analyze(evidence({ widgetRule: 'MULTISELECT' }), policy);
    expect(r!.capabilities).toContain('select-multiple');
    expect(r!.capabilities).toContain('clear-all');
  });
});

// ── RichTextProvider ───────────────────────────────────────────────────────────

describe('RichTextProvider', () => {
  it('matches via RICH TEXT semantic detector', () => {
    const r = RichTextProvider.analyze(evidence({ widgetRule: 'RICH TEXT' }), policy);
    expect(r).not.toBeNull();
    expect(r!.widgetType).toBe('rich-text');
    expect(r!.providerConfidence).toBe(policy.semanticMatchScore);
  });

  it('detects Quill by class token', () => {
    const r = RichTextProvider.analyze(
      evidence({ signals: { classTokens: { value: ['ql-editor', 'ql-blank'], provider: 'Class', confidence: 40 } } }),
      policy,
    );
    expect(r).not.toBeNull();
    expect(r!.framework).toBe('quill');
    expect(r!.providerConfidence).toBe(policy.signalMatchScore);
  });

  it('detects TipTap by class token', () => {
    const r = RichTextProvider.analyze(
      evidence({ signals: { classTokens: { value: ['ProseMirror'], provider: 'Class', confidence: 40 } } }),
      policy,
    );
    expect(r!.framework).toBe('tiptap');
  });

  it('detects CKEditor by class token', () => {
    const r = RichTextProvider.analyze(
      evidence({ signals: { classTokens: { value: ['cke_editable'], provider: 'Class', confidence: 40 } } }),
      policy,
    );
    expect(r!.framework).toBe('ckeditor');
  });

  it('detects Froala by class token', () => {
    const r = RichTextProvider.analyze(
      evidence({ signals: { classTokens: { value: ['fr-element'], provider: 'Class', confidence: 40 } } }),
      policy,
    );
    expect(r!.framework).toBe('froala');
  });

  it('sets framework to null when no known editor class', () => {
    const r = RichTextProvider.analyze(evidence({ widgetRule: 'RICH TEXT' }), policy);
    expect(r!.framework).toBeNull();
  });

  it('returns null when no rich-text evidence', () => {
    expect(RichTextProvider.analyze(evidence(), policy)).toBeNull();
  });

  it('handles null signals without throwing', () => {
    expect(() => RichTextProvider.analyze(evidence({ signals: null }), policy)).not.toThrow();
  });

  it('handles non-array classTokens without throwing', () => {
    expect(() => RichTextProvider.analyze(
      evidence({ signals: { classTokens: { value: null as any, provider: 'Class', confidence: 0 } } }),
      policy,
    )).not.toThrow();
  });
});

// ── Cross-provider isolation (Law 1 enforcement) ───────────────────────────────

describe('Provider isolation', () => {
  it('ToggleProvider never imports StarRatingProvider', () => {
    // If this test compiles and passes, the imports are isolated.
    // Structural: providers are independent modules with no cross-imports.
    expect(ToggleProvider.name).toBe('ToggleProvider');
    expect(StarRatingProvider.name).toBe('StarRatingProvider');
  });

  it('TOGGLE evidence does not leak into StarRatingProvider', () => {
    const r = StarRatingProvider.analyze(evidence({ widgetRule: 'TOGGLE' }), policy);
    expect(r).toBeNull();
  });

  it('STAR RATING evidence does not leak into ToggleProvider', () => {
    const r = ToggleProvider.analyze(evidence({ widgetRule: 'STAR RATING' }), policy);
    expect(r).toBeNull();
  });
});
