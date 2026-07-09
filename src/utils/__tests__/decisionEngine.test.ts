/**
 * decisionEngine.test.ts — Unit + Property tests for Phase 3C
 *
 * Validates:
 *   1. Unit tests — each decision tree branch with explicit inputs
 *   2. Property tests — invariants that must hold for ANY candidate set
 */

import { describe, it, expect } from 'vitest';
import { decide, DefaultDecisionPolicy } from '../decisionEngine';
import type { DecisionPolicy } from '../decisionEngine';
import type { Candidate } from '../candidateCollector';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeCandidate(selector: string, score: number): Candidate {
  return { selector, source: 'CSS', score, evidence: [] };
}

const POLICY = DefaultDecisionPolicy;

// ── Unit tests: decision tree branches ────────────────────────────────────────

describe('decide() — NOT_FOUND branch', () => {
  it('returns NOT_FOUND when candidates array is empty', () => {
    const result = decide([], POLICY);
    expect(result.status).toBe('NOT_FOUND');
    expect(result.winner).toBeUndefined();
    expect(result.meta.candidatesEvaluated).toBe(0);
  });
});

describe('decide() — NEEDS_HEALING branch (below minimumConfidence)', () => {
  it('returns NEEDS_HEALING when top score < minimumConfidence', () => {
    const candidates = [makeCandidate('#a', 39), makeCandidate('#b', 20)];
    const result = decide(candidates, POLICY);
    expect(result.status).toBe('NEEDS_HEALING');
    expect(result.winner).toBeUndefined();
  });

  it('triggers NEEDS_HEALING at exactly minimumConfidence - 1', () => {
    const result = decide([makeCandidate('#a', POLICY.minimumConfidence - 1)], POLICY);
    expect(result.status).toBe('NEEDS_HEALING');
  });
});

describe('decide() — RESOLVED branch (single candidate shortcut)', () => {
  it('resolves single candidate above minimumConfidence when shortcut is on', () => {
    const policy: DecisionPolicy = { ...POLICY, allowSingleCandidateShortcut: true };
    const result = decide([makeCandidate('#a', 50)], policy);
    expect(result.status).toBe('RESOLVED');
    expect(result.winner?.selector).toBe('#a');
  });

  it('does NOT shortcut single candidate when shortcut is disabled', () => {
    const policy: DecisionPolicy = { ...POLICY, allowSingleCandidateShortcut: false };
    // Single candidate above floor but below winner threshold — should NEEDS_HEALING
    const result = decide([makeCandidate('#a', 50)], policy);
    expect(result.status).toBe('NEEDS_HEALING');
  });
});

describe('decide() — AMBIGUOUS branch', () => {
  it('returns AMBIGUOUS when top two scores are within ambiguityMargin', () => {
    const candidates = [makeCandidate('#a', 80), makeCandidate('#b', 75)];
    // separation = 5, ambiguityMargin = 10 → AMBIGUOUS
    const result = decide(candidates, POLICY);
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.winner).toBeUndefined();
    expect(result.meta.scoreSeparation).toBe(5);
  });

  it('is not AMBIGUOUS when separation equals ambiguityMargin + 1', () => {
    const candidates = [makeCandidate('#a', 80), makeCandidate('#b', 69)];
    // separation = 11 > margin 10, top >= threshold 70 → RESOLVED
    const result = decide(candidates, POLICY);
    expect(result.status).toBe('RESOLVED');
  });
});

describe('decide() — NEEDS_HEALING branch (above floor, below threshold)', () => {
  it('returns NEEDS_HEALING when top score is between floor and winnerThreshold', () => {
    const candidates = [makeCandidate('#a', 65), makeCandidate('#b', 40)];
    // top = 65 >= minimum(40) but < winnerThreshold(70), separation = 25 > margin
    const result = decide(candidates, POLICY);
    expect(result.status).toBe('NEEDS_HEALING');
  });
});

describe('decide() — RESOLVED (full pipeline)', () => {
  it('resolves the highest-scoring candidate when all thresholds pass', () => {
    const candidates = [
      makeCandidate('#winner', 85),
      makeCandidate('#runner-up', 50),
    ];
    const result = decide(candidates, POLICY);
    expect(result.status).toBe('RESOLVED');
    expect(result.winner?.selector).toBe('#winner');
    expect(result.meta.topScore).toBe(85);
    expect(result.meta.scoreSeparation).toBe(35);
  });

  it('meta.policyApplied matches the passed policyName', () => {
    const candidates = [makeCandidate('#a', 90), makeCandidate('#b', 50)];
    const result = decide(candidates, POLICY, 'MyPolicy@1');
    expect(result.meta.policyApplied).toBe('MyPolicy@1');
  });
});

describe('decide() — meta correctness', () => {
  it('sets secondScore to null when only one candidate', () => {
    const result = decide([makeCandidate('#a', 80)], POLICY);
    expect(result.meta.secondScore).toBeNull();
    expect(result.meta.scoreSeparation).toBeNull();
  });

  it('sets secondScore when two or more candidates', () => {
    const result = decide([makeCandidate('#a', 80), makeCandidate('#b', 60)], POLICY);
    expect(result.meta.secondScore).toBe(60);
    expect(result.meta.scoreSeparation).toBe(20);
  });

  it('candidatesEvaluated matches input length', () => {
    const candidates = [makeCandidate('#a', 80), makeCandidate('#b', 60), makeCandidate('#c', 30)];
    const result = decide(candidates, POLICY);
    expect(result.meta.candidatesEvaluated).toBe(3);
  });

  it('durationMs is a non-negative number', () => {
    const result = decide([makeCandidate('#a', 80)], POLICY);
    expect(result.meta.durationMs).toBeGreaterThanOrEqual(0);
  });
});

// ── Property tests: invariants that hold for ANY candidate set ─────────────────

describe('decide() — property tests (invariants)', () => {
  function randomScore(): number {
    return Math.floor(Math.random() * 110);  // 0–109 (intentionally allows above 100)
  }

  function randomCandidates(n: number): Candidate[] {
    return Array.from({ length: n }, (_, i) => makeCandidate(`#el-${i}`, randomScore()));
  }

  it('always returns exactly one status string', () => {
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(Math.random() * 6);   // 0–5 candidates
      const result = decide(randomCandidates(n), POLICY);
      expect(typeof result.status).toBe('string');
      expect(result.status.length).toBeGreaterThan(0);
    }
  });

  it('RESOLVED always has a winner with a selector', () => {
    for (let i = 0; i < 500; i++) {
      const candidates = randomCandidates(Math.floor(Math.random() * 5) + 1);
      const result = decide(candidates, POLICY);
      if (result.status === 'RESOLVED') {
        expect(result.winner).toBeDefined();
        expect(typeof result.winner!.selector).toBe('string');
        expect(result.winner!.selector.length).toBeGreaterThan(0);
      }
    }
  });

  it('NOT_FOUND, AMBIGUOUS, NEEDS_HEALING never have a winner', () => {
    const noWinnerStatuses = new Set(['NOT_FOUND', 'AMBIGUOUS', 'NEEDS_HEALING']);
    for (let i = 0; i < 500; i++) {
      const candidates = randomCandidates(Math.floor(Math.random() * 4));
      const result = decide(candidates, POLICY);
      if (noWinnerStatuses.has(result.status)) {
        expect(result.winner).toBeUndefined();
      }
    }
  });

  it('NOT_FOUND only occurs when candidates is empty', () => {
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(Math.random() * 5) + 1;   // 1–5, never 0
      const result = decide(randomCandidates(n), POLICY);
      expect(result.status).not.toBe('NOT_FOUND');
    }
  });

  it('meta.candidatesEvaluated always equals input length', () => {
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(Math.random() * 6);
      const candidates = randomCandidates(n);
      const result = decide(candidates, POLICY);
      expect(result.meta.candidatesEvaluated).toBe(n);
    }
  });

  it('winner score always equals meta.topScore when RESOLVED', () => {
    for (let i = 0; i < 300; i++) {
      const candidates = randomCandidates(Math.floor(Math.random() * 4) + 1);
      const result = decide(candidates, POLICY);
      if (result.status === 'RESOLVED' && result.winner) {
        expect(result.winner.score).toBe(result.meta.topScore);
      }
    }
  });

  it('scoreSeparation is null iff there is only one candidate (or zero)', () => {
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(Math.random() * 2);  // 0 or 1
      const result = decide(randomCandidates(n), POLICY);
      expect(result.meta.scoreSeparation).toBeNull();
    }
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(Math.random() * 4) + 2;  // 2–5
      const result = decide(randomCandidates(n), POLICY);
      expect(result.meta.scoreSeparation).not.toBeNull();
    }
  });
});
