import { describe, it, expect } from 'vitest';
import { analyzeWidget, WIDGET_PROVIDERS, type WidgetProvider } from '../widgetAnalyzer';
import { DEFAULT_WIDGET_DECISION_POLICY }                       from '../widgetDecisionPolicy';
import { buildWidgetEvidence, emptyFrameworkHints }             from '../types/widgetEvidence';
import { validateContribution }                                 from '../types/widgetContribution';
import type { WidgetEvidence }                                  from '../types/widgetEvidence';
import type { WidgetContribution }                              from '../types/widgetContribution';
import type { WidgetDecisionPolicy }                            from '../widgetDecisionPolicy';
import type { RecorderEvent }                                   from '../../utils/recorderParser';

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

function recorderEvent(overrides: Partial<RecorderEvent> = {}): RecorderEvent {
  return {
    token:       'test-token',
    stepNum:     1,
    eventType:   'CLICK',
    selector:    '#btn',
    selectorType:'css',
    value:       '',
    smartName:   'Button',
    tagName:     'button',
    url:         'https://example.com',
    ...overrides,
  } as RecorderEvent;
}

// ── Full pipeline: TOGGLE ──────────────────────────────────────────────────────

describe('analyzeWidget — TOGGLE evidence', () => {
  it('classifies checkbox from TOGGLE widgetRule', () => {
    const result = analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('checkbox');
    expect(result.winner!.winningProvider).toBe('ToggleProvider');
  });

  it('classifies switch from role=switch signal', () => {
    const result = analyzeWidget(evidence({
      signals: { role: { value: 'switch', provider: 'ARIA', confidence: 90 } },
    }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('switch');
  });

  it('winner capabilities include toggle, check, uncheck', () => {
    const result = analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), policy);
    expect(result.winner!.capabilities).toContain('toggle');
    expect(result.winner!.capabilities).toContain('check');
    expect(result.winner!.capabilities).toContain('uncheck');
  });
});

// ── Full pipeline: STAR RATING ─────────────────────────────────────────────────

describe('analyzeWidget — STAR RATING evidence', () => {
  it('classifies star-rating from STAR RATING widgetRule', () => {
    const result = analyzeWidget(evidence({ widgetRule: 'STAR RATING' }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('star-rating');
  });

  it('classifies star-rating from aria-label signal', () => {
    const result = analyzeWidget(evidence({
      signals: { ariaLabel: { value: '4 stars', provider: 'ARIA', confidence: 90 } },
    }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('star-rating');
  });
});

// ── Full pipeline: MULTISELECT ─────────────────────────────────────────────────

describe('analyzeWidget — MULTISELECT evidence', () => {
  it('classifies multi-select from MULTISELECT widgetRule', () => {
    const result = analyzeWidget(evidence({ widgetRule: 'MULTISELECT' }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('multi-select');
  });
});

// ── Full pipeline: RICH TEXT ───────────────────────────────────────────────────

describe('analyzeWidget — RICH TEXT evidence', () => {
  it('classifies rich-text from RICH TEXT widgetRule', () => {
    const result = analyzeWidget(evidence({ widgetRule: 'RICH TEXT' }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('rich-text');
  });

  it('classifies rich-text (quill) from class token', () => {
    const result = analyzeWidget(evidence({
      signals: { classTokens: { value: ['ql-editor'], provider: 'Class', confidence: 40 } },
    }), policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.framework).toBe('quill');
  });
});

// ── Full pipeline: NO_MATCH ────────────────────────────────────────────────────

describe('analyzeWidget — NO_MATCH', () => {
  it('returns NO_MATCH for empty evidence with no signals', () => {
    const result = analyzeWidget(evidence(), policy);
    expect(result.status).toBe('NO_MATCH');
    expect(result.winner).toBeNull();
  });

  it('returns NO_MATCH for null signals', () => {
    const result = analyzeWidget(evidence({ signals: null }), policy);
    expect(result.status).toBe('NO_MATCH');
  });
});

// ── buildWidgetEvidence integration ───────────────────────────────────────────

describe('buildWidgetEvidence + analyzeWidget', () => {
  it('TOGGLE event produces CLASSIFIED result end-to-end', () => {
    const ev = recorderEvent({ widgetRule: 'TOGGLE' });
    const wev = buildWidgetEvidence(ev);
    const result = analyzeWidget(wev, policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.widgetType).toBe('checkbox');
    expect(result.winner!.modelVersion).toBe(1);
  });

  it('event with no widget signals produces NO_MATCH end-to-end', () => {
    const ev  = recorderEvent({ widgetRule: undefined, frameworkHints: undefined, signals: undefined });
    const wev = buildWidgetEvidence(ev);
    expect(wev.detectionConfidence).toBe(0);
    const result = analyzeWidget(wev, policy);
    expect(result.status).toBe('NO_MATCH');
  });

  it('detectionConfidence=100 when widgetRule is set', () => {
    const wev = buildWidgetEvidence(recorderEvent({ widgetRule: 'RICH TEXT' }));
    expect(wev.detectionConfidence).toBe(100);
    expect(wev.matchedDetectors).toContain('RICH TEXT');
  });
});

// ── Provider isolation: throwing provider ──────────────────────────────────────

describe('analyzeWidget — provider failure isolation', () => {
  it('catches a throwing provider and completes with remaining providers', () => {
    const throwingProvider: WidgetProvider = {
      name:     'ThrowingProvider',
      priority: 100,  // runs first
      analyze() { throw new Error('intentional failure'); },
    };

    // Temporarily inject the throwing provider
    WIDGET_PROVIDERS.unshift(throwingProvider);
    try {
      const result = analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), policy);
      // ToggleProvider still runs and classifies correctly
      expect(result.status).toBe('CLASSIFIED');
      expect(result.winner!.widgetType).toBe('checkbox');
    } finally {
      WIDGET_PROVIDERS.shift();  // restore
    }
  });

  it('returns NO_MATCH if all providers throw', () => {
    const thrower: WidgetProvider = {
      name: 'Thrower', priority: 80,
      analyze() { throw new Error('boom'); },
    };
    const result = analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), policy, [thrower]);
    expect(result.status).toBe('NO_MATCH');
  });
});

// ── Malformed contribution validation ─────────────────────────────────────────

describe('validateContribution', () => {
  it('accepts a valid contribution', () => {
    expect(validateContribution({
      provider: 'P', widgetType: 'checkbox', framework: null,
      providerConfidence: 80, capabilities: ['toggle'],
      interactionHints: {}, reason: 'test',
    })).toBe(true);
  });

  it('rejects empty provider name', () => {
    expect(validateContribution({
      provider: '', widgetType: 'checkbox', framework: null,
      providerConfidence: 80, capabilities: ['toggle'],
      interactionHints: {}, reason: '',
    })).toBe(false);
  });

  it('rejects empty widgetType', () => {
    expect(validateContribution({
      provider: 'P', widgetType: '', framework: null,
      providerConfidence: 80, capabilities: [],
      interactionHints: {}, reason: '',
    })).toBe(false);
  });

  it('rejects providerConfidence > 100', () => {
    expect(validateContribution({
      provider: 'P', widgetType: 'toggle', framework: null,
      providerConfidence: 190, capabilities: [],
      interactionHints: {}, reason: '',
    })).toBe(false);
  });

  it('rejects providerConfidence < 0', () => {
    expect(validateContribution({
      provider: 'P', widgetType: 'toggle', framework: null,
      providerConfidence: -5, capabilities: [],
      interactionHints: {}, reason: '',
    })).toBe(false);
  });

  it('rejects null capabilities', () => {
    expect(validateContribution({
      provider: 'P', widgetType: 'toggle', framework: null,
      providerConfidence: 80, capabilities: null as any,
      interactionHints: {}, reason: '',
    })).toBe(false);
  });

  it('malformed contribution from provider is silently skipped by analyzer', () => {
    const badProvider: WidgetProvider = {
      name: 'BadProvider', priority: 100,
      analyze(): WidgetContribution {
        return {
          provider: '', widgetType: '', framework: null,
          providerConfidence: 999, capabilities: null as any,
          interactionHints: {}, reason: '',
        };
      },
    };
    // With only the bad provider, result must be NO_MATCH (bad contribution rejected)
    const result = analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), policy, [badProvider]);
    expect(result.status).toBe('NO_MATCH');
  });
});

// ── Determinism: 100 consecutive calls ────────────────────────────────────────

describe('analyzeWidget — determinism', () => {
  it('produces identical WidgetDecisionResult across 100 consecutive calls', () => {
    const wev    = evidence({ widgetRule: 'TOGGLE' });
    const first  = analyzeWidget(wev, policy);
    for (let i = 0; i < 99; i++) {
      expect(analyzeWidget(wev, policy)).toEqual(first);
    }
  });

  it('produces identical result for STAR RATING across 100 calls', () => {
    const wev   = evidence({ widgetRule: 'STAR RATING',
      signals: { ariaLabel: { value: '3 stars', provider: 'ARIA', confidence: 90 } } });
    const first = analyzeWidget(wev, policy);
    for (let i = 0; i < 99; i++) {
      expect(analyzeWidget(wev, policy)).toEqual(first);
    }
  });

  it('produces identical NO_MATCH across 100 calls for empty evidence', () => {
    const wev   = evidence();
    const first = analyzeWidget(wev, policy);
    for (let i = 0; i < 99; i++) {
      expect(analyzeWidget(wev, policy)).toEqual(first);
    }
  });
});

// ── Analyzer purity: no side effects ──────────────────────────────────────────

describe('analyzeWidget — purity', () => {
  it('does not mutate the WidgetEvidence argument', () => {
    const wev    = evidence({ widgetRule: 'TOGGLE' });
    const before = JSON.stringify(wev);
    analyzeWidget(wev, policy);
    expect(JSON.stringify(wev)).toBe(before);
  });

  it('does not mutate the policy argument', () => {
    const p      = { ...DEFAULT_WIDGET_DECISION_POLICY };
    const before = JSON.stringify(p);
    analyzeWidget(evidence({ widgetRule: 'TOGGLE' }), p);
    expect(JSON.stringify(p)).toBe(before);
  });
});
