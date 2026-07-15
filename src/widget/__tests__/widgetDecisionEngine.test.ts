import { describe, it, expect } from 'vitest';
import { widgetDecisionEngine }           from '../widgetDecisionEngine';
import { DEFAULT_WIDGET_DECISION_POLICY } from '../widgetDecisionPolicy';
import type { WidgetContribution }        from '../types/widgetContribution';
import type { WidgetDecisionPolicy }      from '../widgetDecisionPolicy';

const policy = DEFAULT_WIDGET_DECISION_POLICY;

function contribution(overrides: Partial<WidgetContribution> = {}): WidgetContribution {
  return {
    provider:           'TestProvider',
    widgetType:         'checkbox',
    framework:          null,
    providerConfidence: 80,
    capabilities:       ['toggle'],
    interactionHints:   {},
    reason:             'test',
    ...overrides,
  };
}

// ── CLASSIFIED ─────────────────────────────────────────────────────────────────

describe('widgetDecisionEngine — CLASSIFIED', () => {
  it('returns CLASSIFIED for a single contribution above threshold', () => {
    const result = widgetDecisionEngine([contribution({ providerConfidence: 95 })], policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner).not.toBeNull();
    expect(result.winner!.widgetType).toBe('checkbox');
  });

  it('selects the highest-scoring contribution as winner', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'A', widgetType: 'checkbox',   providerConfidence: 75 }),
      contribution({ provider: 'B', widgetType: 'star-rating', providerConfidence: 95 }),
    ], policy);
    expect(result.status).toBe('CLASSIFIED');
    expect(result.winner!.winningProvider).toBe('B');
    expect(result.winner!.widgetType).toBe('star-rating');
  });

  it('gap above ambiguityMargin produces CLASSIFIED, not AMBIGUOUS', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'A', providerConfidence: 95 }),
      contribution({ provider: 'B', providerConfidence: 75 }),  // gap = 20 > margin 10
    ], policy);
    expect(result.status).toBe('CLASSIFIED');
  });

  it('populates ambiguityGap correctly for two contributions', () => {
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 90 }),
      contribution({ providerConfidence: 70 }),
    ], policy);
    expect(result.ambiguityGap).toBe(20);
  });

  it('sets ambiguityGap to null for single contribution', () => {
    const result = widgetDecisionEngine([contribution()], policy);
    expect(result.ambiguityGap).toBeNull();
  });
});

// ── AMBIGUOUS ──────────────────────────────────────────────────────────────────

describe('widgetDecisionEngine — AMBIGUOUS', () => {
  it('returns AMBIGUOUS when gap < ambiguityMargin', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'A', widgetType: 'checkbox',    providerConfidence: 80 }),
      contribution({ provider: 'B', widgetType: 'star-rating', providerConfidence: 75 }),  // gap = 5 < 10
    ], policy);
    expect(result.status).toBe('AMBIGUOUS');
  });

  it('still returns a winner on AMBIGUOUS', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'A', providerConfidence: 80 }),
      contribution({ provider: 'B', providerConfidence: 75 }),
    ], policy);
    expect(result.winner).not.toBeNull();
    expect(result.winner!.winningProvider).toBe('A');
  });

  it('populates ambiguityGap on AMBIGUOUS', () => {
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 80 }),
      contribution({ providerConfidence: 76 }),
    ], policy);
    expect(result.ambiguityGap).toBe(4);
  });

  it('decisionReason mentions ambiguity margin on AMBIGUOUS', () => {
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 80 }),
      contribution({ providerConfidence: 75 }),
    ], policy);
    expect(result.winner!.decisionMetadata.decisionReason).toContain('ambiguity margin');
  });

  it('returns CLASSIFIED when gap exactly equals ambiguityMargin', () => {
    // gap < margin triggers ambiguous; gap === margin is not ambiguous
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 90 }),
      contribution({ providerConfidence: 80 }),  // gap = 10 = margin
    ], policy);
    expect(result.status).toBe('CLASSIFIED');
  });
});

// ── LOW_CONFIDENCE ─────────────────────────────────────────────────────────────

describe('widgetDecisionEngine — LOW_CONFIDENCE', () => {
  it('returns LOW_CONFIDENCE when winner score below threshold', () => {
    const result = widgetDecisionEngine(
      [contribution({ providerConfidence: 50 })],  // below threshold 60
      policy,
    );
    expect(result.status).toBe('LOW_CONFIDENCE');
    expect(result.winner).toBeNull();
  });

  it('still returns contributions on LOW_CONFIDENCE', () => {
    const result = widgetDecisionEngine(
      [contribution({ providerConfidence: 40 })],
      policy,
    );
    expect(result.contributions).toHaveLength(1);
  });

  it('returns LOW_CONFIDENCE for score exactly at threshold minus 1', () => {
    const result = widgetDecisionEngine(
      [contribution({ providerConfidence: policy.minConfidenceThreshold - 1 })],
      policy,
    );
    expect(result.status).toBe('LOW_CONFIDENCE');
  });

  it('returns CLASSIFIED for score exactly at threshold', () => {
    const result = widgetDecisionEngine(
      [contribution({ providerConfidence: policy.minConfidenceThreshold })],
      policy,
    );
    expect(result.status).toBe('CLASSIFIED');
  });
});

// ── NO_MATCH ───────────────────────────────────────────────────────────────────

describe('widgetDecisionEngine — NO_MATCH', () => {
  it('returns NO_MATCH for empty contributions', () => {
    const result = widgetDecisionEngine([], policy);
    expect(result.status).toBe('NO_MATCH');
    expect(result.winner).toBeNull();
  });

  it('returns empty contributions array on NO_MATCH', () => {
    const result = widgetDecisionEngine([], policy);
    expect(result.contributions).toHaveLength(0);
  });

  it('ambiguityGap is null on NO_MATCH', () => {
    const result = widgetDecisionEngine([], policy);
    expect(result.ambiguityGap).toBeNull();
  });
});

// ── Decision Metadata ──────────────────────────────────────────────────────────

describe('widgetDecisionEngine — decision metadata', () => {
  it('candidateCount reflects number of contributions', () => {
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 95 }),
      contribution({ providerConfidence: 80 }),
    ], policy);
    expect(result.winner!.decisionMetadata.candidateCount).toBe(2);
  });

  it('policyVersion matches the policy used', () => {
    const result = widgetDecisionEngine([contribution({ providerConfidence: 90 })], policy);
    expect(result.winner!.decisionMetadata.policyVersion).toBe(policy.policyVersion);
  });

  it('ambiguityGap in metadata matches result.ambiguityGap', () => {
    const result = widgetDecisionEngine([
      contribution({ providerConfidence: 90 }),
      contribution({ providerConfidence: 70 }),
    ], policy);
    expect(result.winner!.decisionMetadata.ambiguityGap).toBe(result.ambiguityGap);
  });

  it('decisionReason is a non-empty string', () => {
    const result = widgetDecisionEngine([contribution({ providerConfidence: 90 })], policy);
    expect(typeof result.winner!.decisionMetadata.decisionReason).toBe('string');
    expect(result.winner!.decisionMetadata.decisionReason.length).toBeGreaterThan(0);
  });

  it('allContributions preserves all passed contributions', () => {
    const contributions = [
      contribution({ provider: 'A', providerConfidence: 95 }),
      contribution({ provider: 'B', providerConfidence: 70 }),
    ];
    const result = widgetDecisionEngine(contributions, policy);
    expect(result.winner!.allContributions).toHaveLength(2);
    expect(result.winner!.allContributions.map(c => c.provider)).toContain('A');
    expect(result.winner!.allContributions.map(c => c.provider)).toContain('B');
  });
});

// ── Policy threshold exercises ─────────────────────────────────────────────────

describe('widgetDecisionEngine — custom policy', () => {
  const strictPolicy: WidgetDecisionPolicy = {
    ...policy,
    minConfidenceThreshold: 90,
    ambiguityMargin:        20,
    policyVersion:          99,
  };

  it('applies custom minConfidenceThreshold', () => {
    const result = widgetDecisionEngine(
      [contribution({ providerConfidence: 85 })],  // above default 60, below strict 90
      strictPolicy,
    );
    expect(result.status).toBe('LOW_CONFIDENCE');
  });

  it('applies custom ambiguityMargin', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'A', providerConfidence: 95 }),
      contribution({ provider: 'B', providerConfidence: 80 }),  // gap=15 < strict margin 20
    ], strictPolicy);
    expect(result.status).toBe('AMBIGUOUS');
  });

  it('writes custom policyVersion into metadata', () => {
    const result = widgetDecisionEngine([contribution({ providerConfidence: 95 })], strictPolicy);
    expect(result.winner!.decisionMetadata.policyVersion).toBe(99);
  });
});

// ── Tie-breaking ───────────────────────────────────────────────────────────────

describe('widgetDecisionEngine — tie-breaking', () => {
  it('tie broken by registry insertion order (first in array wins)', () => {
    const result = widgetDecisionEngine([
      contribution({ provider: 'first',  providerConfidence: 80 }),
      contribution({ provider: 'second', providerConfidence: 80 }),
    ], policy);
    // Both are within ambiguityMargin (gap=0), so AMBIGUOUS, but winner is first
    expect(result.winner!.winningProvider).toBe('first');
  });
});
