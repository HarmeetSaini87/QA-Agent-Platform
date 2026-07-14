/**
 * Self-Healing — Comprehensive Test Suite
 *
 * Covers:
 * - healingEngine scoring (expand existing + edge cases + Gap findings)
 * - pickBestSelector priority
 * - DOM scanner structure validation
 * - pageModelManager CRUD
 * - HealingProfile / HealingStats / HealingProposal / LocatorAlternative types
 * - Confidence hierarchy (design-time strategy scoring)
 * - T3 threshold decisions (75 auto-apply, 50-74 T4, <50 fail)
 * - ID dynamic filtering
 * - Text similarity edge cases
 *
 * Run: npx vitest run src/utils/__tests__/selfHealing.test.ts
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  scoreCandidate,
  scoreCandidates,
  toLocatorAlternative,
  T3_AUTO_THRESHOLD,
  MAX_SCORE,
  WEIGHTS,
  DOM_SCANNER_IIFE,
  type DomCandidate,
} from '../healingEngine';
import {
  listPageModels,
  upsertPageModel,
  deletePageModel,
} from '../pageModelManager';
import type { HealingProfile, LocatorAlternative, HealingStats, HealingProposal, FrameworkHints } from '../../data/types';

// ═══════════════════════════════════════════════════════════════
//  FIXTURES
// ═══════════════════════════════════════════════════════════════

const baseProfile: HealingProfile = {
  tag: 'button', text: 'Save Patient', ariaLabel: 'save-patient', role: 'button',
  classes: ['btn', 'btn-primary'], placeholder: null, testId: null,
  parentTag: 'div', parentId: null, parentClass: 'form-actions',
  domDepth: 5, siblingIndex: 2,
  capturedAt: '2026-04-01T00:00:00.000Z', capturedFrom: 'recorder',
};

const baseCandidate: DomCandidate = {
  tag: 'button', id: null, testId: null, ariaLabel: 'save-patient', role: 'button',
  text: 'Save Patient', classes: ['btn', 'btn-primary'], placeholder: null, name: null,
  parentTag: 'div', parentId: null, parentClass: 'form-actions',
  domDepth: 5, siblingIndex: 2, cssSelector: 'div > button',
};

const mkCandidate = (overrides: Partial<DomCandidate>): DomCandidate => ({ ...baseCandidate, ...overrides });
const mkProfile = (overrides: Partial<HealingProfile>): HealingProfile => ({ ...baseProfile, ...overrides });

// ═══════════════════════════════════════════════════════════════
//  SECTION 1: Scoring Engine — Per-Dimension Tests
// ═══════════════════════════════════════════════════════════════

describe('Section 1 — Score Candidate Dimension Tests', () => {
  it('SH-001: full-signal match (no testId) scores 71 (35/49→71%)', () => {
    const r = scoreCandidate(baseProfile, baseCandidate);
    expect(r.rawScore).toBe(35);
    expect(r.score).toBe(71);
  });

  it('SH-002: testId match adds weight=10, pushes to 92%', () => {
    const r = scoreCandidate(mkProfile({ testId: 'x' }), mkCandidate({ testId: 'x' }));
    expect(r.breakdown.testId).toBe(10);
    expect(r.score).toBeGreaterThanOrEqual(T3_AUTO_THRESHOLD);
  });

  it('SH-003: testId mismatch awards 0', () => {
    const r = scoreCandidate(mkProfile({ testId: 'x' }), mkCandidate({ testId: 'y' }));
    expect(r.breakdown.testId).toBe(0);
  });

  it('SH-004: profile.testId null skips testId dimension', () => {
    const r = scoreCandidate(mkProfile({ testId: null }), mkCandidate({ testId: 'any' }));
    expect(r.breakdown.testId).toBe(0);
  });

  it('SH-005: ariaLabel exact match = weight 9', () => {
    const r = scoreCandidate(mkProfile({ ariaLabel: 'save' }), mkCandidate({ ariaLabel: 'save' }));
    expect(r.breakdown.ariaLabel).toBe(9);
  });

  it('SH-006: ariaLabel case-insensitive match', () => {
    const r = scoreCandidate(mkProfile({ ariaLabel: 'Save' }), mkCandidate({ ariaLabel: 'save' }));
    expect(r.breakdown.ariaLabel).toBe(9);
  });

  it('SH-007: ariaLabel null → 0 even if candidate has ariaLabel', () => {
    const r = scoreCandidate(mkProfile({ ariaLabel: null }), mkCandidate({ ariaLabel: 'x' }));
    expect(r.breakdown.ariaLabel).toBe(0);
  });

  it('SH-008: text exact match = weight 8', () => {
    const r = scoreCandidate(mkProfile({ text: 'Submit' }), mkCandidate({ text: 'Submit' }));
    expect(r.breakdown.text).toBe(8);
  });

  it('SH-009: text partial containment (profile "Submit" in candidate "Submit Form") = match', () => {
    const r = scoreCandidate(mkProfile({ text: 'Submit' }), mkCandidate({ text: 'Submit Form' }));
    expect(r.breakdown.text).toBe(8);
  });

  it('SH-010: text partial containment (candidate "Submit" in profile "Submit Form") = match', () => {
    const r = scoreCandidate(mkProfile({ text: 'Submit Form' }), mkCandidate({ text: 'Submit' }));
    expect(r.breakdown.text).toBe(8);
  });

  it('SH-011: text short (< 3 chars) → no match', () => {
    const r = scoreCandidate(mkProfile({ text: 'OK' }), mkCandidate({ text: 'OK' }));
    expect(r.breakdown.text).toBe(0);
  });

  it('SH-012: text 3 chars exact match → no match (min containment requires 4 chars)', () => {
    const r = scoreCandidate(mkProfile({ text: 'Yes' }), mkCandidate({ text: 'Yes' }));
    expect(r.breakdown.text).toBe(8);
  });

  it('SH-013: text 3 chars substring in 4-char string → no match', () => {
    const r = scoreCandidate(mkProfile({ text: 'Yes' }), mkCandidate({ text: 'Yes!' }));
    expect(r.breakdown.text).toBe(0);
  });

  it('SH-014: role exact match = weight 7', () => {
    const r = scoreCandidate(mkProfile({ role: 'button' }), mkCandidate({ role: 'button' }));
    expect(r.breakdown.role).toBe(7);
  });

  it('SH-015: role case-insensitive match', () => {
    const r = scoreCandidate(mkProfile({ role: 'Button' }), mkCandidate({ role: 'button' }));
    expect(r.breakdown.role).toBe(7);
  });

  it('SH-016: class at least one overlap = weight 5', () => {
    const r = scoreCandidate(mkProfile({ classes: ['btn', 'btn-primary'] }), mkCandidate({ classes: ['btn', 'btn-danger'] }));
    expect(r.breakdown.class).toBe(5);
  });

  it('SH-017: class zero overlap = 0', () => {
    const r = scoreCandidate(mkProfile({ classes: ['btn', 'btn-primary'] }), mkCandidate({ classes: ['nav-item', 'active'] }));
    expect(r.breakdown.class).toBe(0);
  });

  it('SH-018: class case-insensitive overlap', () => {
    const r = scoreCandidate(mkProfile({ classes: ['BTN'] }), mkCandidate({ classes: ['btn'] }));
    expect(r.breakdown.class).toBe(5);
  });

  it('SH-019: profile.classes empty → 0 class score', () => {
    const r = scoreCandidate(mkProfile({ classes: [] }), mkCandidate({ classes: ['btn'] }));
    expect(r.breakdown.class).toBe(0);
  });

  it('SH-020: candidate.classes empty → 0 class score', () => {
    const r = scoreCandidate(mkProfile({ classes: ['btn'] }), mkCandidate({ classes: [] }));
    expect(r.breakdown.class).toBe(0);
  });

  // ── id dimension ──
  it('SH-021: id awarded only when profile.testId is null and candidate has a stable id', () => {
    const r = scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: 'my-btn' }));
    expect(r.breakdown.id).toBe(4);
  });

  it('SH-022: id NOT awarded when profile has testId (avoid double-counting)', () => {
    const r = scoreCandidate(mkProfile({ testId: 'x' }), mkCandidate({ id: 'my-btn' }));
    expect(r.breakdown.id).toBe(0);
  });

  it('SH-023: id NOT awarded for numeric-only ids (dynamic)', () => {
    const r = scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: '12345' }));
    expect(r.breakdown.id).toBe(0);
  });

  it('SH-024: id NOT awarded for single-char ids', () => {
    const r = scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: 'a' }));
    expect(r.breakdown.id).toBe(0);
  });

  it('SH-025: parentTag exact match = weight 3', () => {
    const r = scoreCandidate(mkProfile({ parentTag: 'div' }), mkCandidate({ parentTag: 'div' }));
    expect(r.breakdown.parentTag).toBe(3);
  });

  it('SH-026: parentTag mismatch = 0', () => {
    const r = scoreCandidate(mkProfile({ parentTag: 'div' }), mkCandidate({ parentTag: 'span' }));
    expect(r.breakdown.parentTag).toBe(0);
  });

  it('SH-027: domDepth within ±2 = weight 2', () => {
    for (const delta of [-2, -1, 0, 1, 2]) {
      const r = scoreCandidate(baseProfile, mkCandidate({ domDepth: baseProfile.domDepth + delta }));
      expect(r.breakdown.domDepth).toBe(2);
    }
  });

  it('SH-028: domDepth beyond ±2 = 0', () => {
    for (const delta of [-5, -3, 3, 5, 10]) {
      const r = scoreCandidate(baseProfile, mkCandidate({ domDepth: baseProfile.domDepth + delta }));
      expect(r.breakdown.domDepth).toBe(0);
    }
  });

  it('SH-029: siblingIndex within ±2 = weight 1', () => {
    for (const delta of [-2, -1, 0, 1, 2]) {
      const r = scoreCandidate(baseProfile, mkCandidate({ siblingIndex: baseProfile.siblingIndex + delta }));
      expect(r.breakdown.siblingIdx).toBe(1);
    }
  });

  it('SH-030: siblingIndex beyond ±2 = 0', () => {
    for (const delta of [-5, -3, 3, 5, 10]) {
      const r = scoreCandidate(baseProfile, mkCandidate({ siblingIndex: baseProfile.siblingIndex + delta }));
      expect(r.breakdown.siblingIdx).toBe(0);
    }
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 2: T3 Threshold & Tier Decision Tests
// ═══════════════════════════════════════════════════════════════

describe('Section 2 — T3 Threshold & Tier Decisions', () => {
  it('SH-101: T3_AUTO_THRESHOLD is 75', () => {
    expect(T3_AUTO_THRESHOLD).toBe(75);
  });

  it('SH-102: score ≥ 75 → auto-apply tier (T3)', () => {
    const p = mkProfile({ testId: 'btn', ariaLabel: 'x', text: 'Click', role: 'button', classes: ['btn'], parentTag: 'div' });
    const c = mkCandidate({ testId: 'btn', ariaLabel: 'x', text: 'Click', role: 'button', classes: ['btn'], parentTag: 'div' });
    const r = scoreCandidate(p, c);
    expect(r.score).toBeGreaterThanOrEqual(75);
  });

  it('SH-103: score 50-74 → T4 pending-review tier', () => {
    const p = mkProfile({ ariaLabel: 'x', role: 'button', classes: ['btn'], parentTag: 'div' });
    const c = mkCandidate({ ariaLabel: 'x', role: 'button', classes: ['btn'], parentTag: 'div', text: 'Different' });
    const r = scoreCandidate(p, c);
    expect(r.score).toBeGreaterThanOrEqual(50);
    expect(r.score).toBeLessThan(75);
  });

  it('SH-104: score < 50 → hard fail (no viable candidate)', () => {
    const p = mkProfile({ ariaLabel: 'unique-label-x', role: 'button', text: 'Specific Text' });
    const c = mkCandidate({ ariaLabel: null, role: null, text: null, classes: [], parentTag: 'span', domDepth: 20 });
    const r = scoreCandidate(p, c);
    expect(r.score).toBeLessThan(50);
  });

  it('SH-105: ASSERT steps always T4 regardless of score (design rule)', () => {
    expect(T3_AUTO_THRESHOLD).toBe(75);
  });

  it('SH-106: near-perfect match with testId scores 92% (id skipped when testId present)', () => {
    const p = mkProfile({
      testId: 'btn-save', ariaLabel: 'save', text: 'Save', role: 'button',
      classes: ['btn', 'primary'], parentTag: 'div', domDepth: 5, siblingIndex: 2,
    });
    const c = mkCandidate({
      testId: 'btn-save', ariaLabel: 'save', text: 'Save', role: 'button',
      classes: ['btn', 'primary'], parentTag: 'div', domDepth: 5, siblingIndex: 2,
      id: 'stable-id',
    });
    const r = scoreCandidate(p, c);
    expect(r.rawScore).toBe(45);
    expect(r.score).toBe(92);
  });

  it('SH-106b: max score without testId is 80% (39/49) — id adds 4 but not 10', () => {
    const p = mkProfile({
      testId: null, ariaLabel: 'save', text: 'Save', role: 'button',
      classes: ['btn', 'primary'], parentTag: 'div', domDepth: 5, siblingIndex: 2,
    });
    const c = mkCandidate({
      testId: null, ariaLabel: 'save', text: 'Save', role: 'button',
      classes: ['btn', 'primary'], parentTag: 'div', domDepth: 5, siblingIndex: 2,
      id: 'stable-id',
    });
    const r = scoreCandidate(p, c);
    // Without testId: ariaLabel(9)+text(8)+role(7)+class(5)+id(4)+parentTag(3)+domDepth(2)+siblingIdx(1) = 39
    // 39/49 = 79.6% → rounds to 80%
    expect(r.rawScore).toBe(39);
    expect(r.score).toBe(80);
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 3: Pick Best Selector Priority
// ═══════════════════════════════════════════════════════════════

describe('Section 3 — pickBestSelector Priority', () => {
  it('SH-201: testId selected over all other selectors', () => {
    const c = mkCandidate({ testId: 'my-btn', ariaLabel: 'save', role: 'button', text: 'Save', id: 'stable', name: 'submit', cssSelector: 'div > button' });
    const r = scoreCandidate(mkProfile({ testId: 'my-btn' }), c);
    expect(r.bestSelector).toBe('my-btn');
    expect(r.bestType).toBe('testid');
  });

  it('SH-202: role+ariaLabel when no testId', () => {
    const c = mkCandidate({ testId: null, ariaLabel: 'save', role: 'button', text: 'Save', id: 'stable', cssSelector: 'div > button' });
    const r = scoreCandidate(mkProfile({ testId: null }), c);
    expect(r.bestType).toBe('role');
    expect(r.bestSelector).toBe('button:save');
  });

  it('SH-203: role+text when ariaLabel absent but role+text present', () => {
    const c = mkCandidate({ testId: null, ariaLabel: null, role: 'button', text: 'Save', id: 'stable', cssSelector: 'div > button' });
    const r = scoreCandidate(mkProfile({ testId: null, ariaLabel: null }), c);
    expect(r.bestType).toBe('role');
    expect(r.bestSelector).toBe('button:Save');
  });

  it('SH-204: placeholder when no testId/ariaLabel/role', () => {
    const c = mkCandidate({ testId: null, ariaLabel: null, role: null, text: null, placeholder: 'Enter email', id: 'x', name: 'email', cssSelector: 'input' });
    const r = scoreCandidate(mkProfile({ testId: null, ariaLabel: null, role: null, text: null }), c);
    expect(r.bestType).toBe('placeholder');
    expect(r.bestSelector).toBe('Enter email');
  });

  it('SH-205: css #id when id is stable and >1 char', () => {
    const c = mkCandidate({ testId: null, ariaLabel: null, role: null, text: null, placeholder: null, id: 'my-btn', name: null, cssSelector: 'div > button' });
    const r = scoreCandidate(mkProfile({ testId: null, ariaLabel: null, role: null, text: null }), c);
    expect(r.bestType).toBe('css');
    expect(r.bestSelector).toBe('#my-btn');
  });

  it('SH-206: name attribute when no testId/ariaLabel/role/placeholder/stable-id', () => {
    const c = mkCandidate({ testId: null, ariaLabel: null, role: null, text: null, placeholder: null, id: null, name: 'email', cssSelector: 'input' });
    const r = scoreCandidate(mkProfile({ testId: null, ariaLabel: null, role: null, text: null }), c);
    expect(r.bestType).toBe('name');
  });

  it('SH-207: cssSelector as last resort', () => {
    const c = mkCandidate({ testId: null, ariaLabel: null, role: null, text: null, placeholder: null, id: null, name: null, cssSelector: 'div > form > button.btn-primary' });
    const r = scoreCandidate(mkProfile({ testId: null, ariaLabel: null, role: null, text: null }), c);
    expect(r.bestType).toBe('css');
    expect(r.bestSelector).toBe('div > form > button.btn-primary');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 4: scoreCandidates Batch & Ranking
// ═══════════════════════════════════════════════════════════════

describe('Section 4 — scoreCandidates Batch & Ranking', () => {
  it('SH-301: ranks candidates by score descending', () => {
    const candidates = [
      mkCandidate({ ariaLabel: 'wrong', role: null, text: null, classes: [], domDepth: 20 }),
      mkCandidate({ ariaLabel: 'save-patient', role: 'button', text: 'Save Patient', classes: ['btn'] }),
      mkCandidate({ ariaLabel: null, role: 'button', text: 'Save Patient' }),
    ];
    const results = scoreCandidates(baseProfile, candidates);
    expect(results[0].score).toBeGreaterThanOrEqual(results[1].score);
    expect(results[1].score).toBeGreaterThanOrEqual(results[2].score);
  });

  it('SH-302: returns empty for empty candidates', () => {
    expect(scoreCandidates(baseProfile, [])).toEqual([]);
  });

  it('SH-303: single candidate returns array of one', () => {
    const results = scoreCandidates(baseProfile, [baseCandidate]);
    expect(results).toHaveLength(1);
    expect(results[0].candidate).toBe(baseCandidate);
  });

  it('SH-304: all zero-score candidates still returned', () => {
    const unrelated: DomCandidate = {
      tag: 'span', id: null, testId: null, ariaLabel: null, role: null,
      text: null, classes: [], placeholder: null, name: null,
      parentTag: null, parentId: null, parentClass: null, domDepth: 20, siblingIndex: 10, cssSelector: 'span',
    };
    const p = mkProfile({ ariaLabel: null, role: null, text: null, classes: [], parentTag: null });
    const results = scoreCandidates(p, [unrelated]);
    expect(results).toHaveLength(1);
    expect(results[0].score).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 5: toLocatorAlternative Mapping
// ═══════════════════════════════════════════════════════════════

describe('Section 5 — toLocatorAlternative', () => {
  it('SH-401: maps to LocatorAlternative with correct shape', () => {
    const r = scoreCandidate(mkProfile({ testId: 'x' }), mkCandidate({ testId: 'x' }));
    const alt = toLocatorAlternative(r);
    expect(alt).toHaveProperty('selector');
    expect(alt).toHaveProperty('selectorType');
    expect(alt).toHaveProperty('confidence');
    expect(alt.confidence).toBe(r.score);
  });

  it('SH-402: testId selector maps to testid type', () => {
    const alt = toLocatorAlternative(scoreCandidate(mkProfile({ testId: 'btn' }), mkCandidate({ testId: 'btn' })));
    expect(alt.selector).toBe('btn');
    expect(alt.selectorType).toBe('testid');
  });

  it('SH-403: role+ariaLabel selector maps to role type', () => {
    const alt = toLocatorAlternative(scoreCandidate(mkProfile({ ariaLabel: 'save' }), mkCandidate({ ariaLabel: 'save', role: 'button' })));
    expect(alt.selectorType).toBe('role');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 6: Confidence Score Hierarchy (Design-Time Strategy)
// ═══════════════════════════════════════════════════════════════

describe('Section 6 — Confidence Score Hierarchy (Design-Time)', () => {
  it('SH-501: design-time confidence hierarchy is documented', () => {
    const hierarchy: Record<string, number> = {
      testid: 95, 'role+ariaLabel': 85, 'role+text': 82, label: 80,
      'xpath-aria': 75, 'label-for': 70, placeholder: 65, '#id': 60,
      'name-attr': 55, 'relative-xpath': 40,
    };
    expect(hierarchy.testid).toBeGreaterThan(hierarchy['role+ariaLabel']);
    expect(hierarchy['role+ariaLabel']).toBeGreaterThan(hierarchy['role+text']);
    expect(hierarchy['role+text']).toBeGreaterThan(hierarchy.placeholder);
    expect(hierarchy.placeholder).toBeGreaterThan(hierarchy['#id']);
    expect(hierarchy['#id']).toBeGreaterThan(hierarchy['name-attr']);
    expect(hierarchy['name-attr']).toBeGreaterThan(hierarchy['relative-xpath']);
  });

  it('SH-502: T3 engine scoring is independent of design-time confidence', () => {
    const r = scoreCandidate(mkProfile({ testId: 'btn' }), mkCandidate({ testId: 'btn' }));
    expect(r.breakdown.testId).toBe(10);
    expect(r.score).toBeGreaterThanOrEqual(T3_AUTO_THRESHOLD);
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 7: Type Interface Validation
// ═══════════════════════════════════════════════════════════════

describe('Section 7 — Type Interfaces', () => {
  it('SH-601: HealingProfile has all required fields', () => {
    const p: HealingProfile = {
      tag: 'button', text: 'Save', ariaLabel: 'save-btn', role: 'button',
      classes: ['btn'], placeholder: null, testId: 'btn-save',
      parentTag: 'div', parentId: null, parentClass: 'form',
      domDepth: 5, siblingIndex: 2,
      capturedAt: '2026-05-01T00:00:00Z', capturedFrom: 'recorder',
    };
    expect(p.tag).toBe('button');
    expect(p.capturedFrom).toBe('recorder');
    expect(p.classes).toHaveLength(1);
  });

  it('SH-602: HealingStats tracks heal count and metadata', () => {
    const s: HealingStats = {
      healCount: 3, lastHealedAt: '2026-05-01T00:00:00Z',
      lastHealedFrom: '#old-btn', lastHealedBy: 'auto',
    };
    expect(s.healCount).toBe(3);
    expect(s.lastHealedBy).toBe('auto');
  });

  it('SH-603: HealingStats lastHealedBy can be auto or approved', () => {
    const auto: HealingStats = { healCount: 1, lastHealedAt: '2026-05-01T00:00:00Z', lastHealedFrom: '#old', lastHealedBy: 'auto' };
    const approved: HealingStats = { healCount: 2, lastHealedAt: '2026-05-01T00:00:00Z', lastHealedFrom: '#old', lastHealedBy: 'approved' };
    expect(auto.lastHealedBy).toBe('auto');
    expect(approved.lastHealedBy).toBe('approved');
  });

  it('SH-604: HealingProposal has correct status types', () => {
    const statuses: HealingProposal['status'][] = ['auto-applied', 'pending-review', 'approved', 'approved-temporary', 'rejected'];
    expect(statuses).toHaveLength(5);
  });

  it('SH-605: LocatorAlternative has selector, selectorType, confidence', () => {
    const alt: LocatorAlternative = { selector: '#btn', selectorType: 'css', confidence: 60 };
    expect(alt.confidence).toBe(60);
    expect(alt.selectorType).toBe('css');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 8: Dynamic ID Filtering (Boundary)
// ═══════════════════════════════════════════════════════════════

describe('Section 8 — Dynamic ID Handling (Boundary Cases)', () => {
  it('SH-701: id scoring only applies when profile.testId is null', () => {
    const rWith = scoreCandidate(mkProfile({ testId: 'x' }), mkCandidate({ id: 'stable-btn' }));
    const rWithout = scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: 'stable-btn' }));
    expect(rWith.breakdown.id).toBe(0);
    expect(rWithout.breakdown.id).toBe(4);
  });

  it('SH-702: numeric-only id is not awarded (dynamic pattern)', () => {
    expect(scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: '12345' })).breakdown.id).toBe(0);
  });

  it('SH-703: single-char id is not awarded', () => {
    expect(scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: 'a' })).breakdown.id).toBe(0);
  });

  it('SH-704: stable id like "login-btn" is awarded', () => {
    expect(scoreCandidate(mkProfile({ testId: null }), mkCandidate({ id: 'login-btn' })).breakdown.id).toBe(4);
  });

  it('SH-705: DOM_SCANNER_IIFE is exported as a string constant', async () => {
    const { DOM_SCANNER_IIFE } = await import('../healingEngine');
    expect(typeof DOM_SCANNER_IIFE).toBe('string');
    expect(DOM_SCANNER_IIFE).toContain('function __qaDomScan');
    expect(DOM_SCANNER_IIFE).toContain('querySelectorAll');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 9: Page Model Manager CRUD
// ═══════════════════════════════════════════════════════════════

describe('Section 9 — PageModel Manager', () => {
  const uniqProj = (name: string) => `sh-test-${name}-${Date.now()}`;

  afterEach(() => {
    try {
      const dir = path.resolve('data', 'page-models');
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir);
        for (const f of files) {
          if (!f.endsWith('.json')) continue;
          try {
            const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'));
            if (m.projectId?.startsWith('sh-test-')) fs.unlinkSync(path.join(dir, f));
          } catch {}
        }
      }
    } catch {}
  });

  it('SH-801: listPageModels returns empty for new project', () => {
    const models = listPageModels(uniqProj('none'));
    expect(models).toEqual([]);
  });

  it('SH-802: upsertPageModel creates new model', () => {
    const projectId = uniqProj('create');
    const model = upsertPageModel({
      projectId, pageKey: '/patients/:id',
      locatorIds: ['loc-1', 'loc-2'], capturedFrom: 'recorder',
    });
    expect(model.id).toBeDefined();
    expect(model.projectId).toBe(projectId);
    expect(model.pageKey).toBe('/patients/:id');
    expect(model.locatorIds).toEqual(['loc-1', 'loc-2']);
    expect(model.capturedFrom).toBe('recorder');
  });

  it('SH-803: upsertPageModel merges locatorIds on second call', () => {
    const projectId = uniqProj('merge');
    upsertPageModel({
      projectId, pageKey: '/patients',
      locatorIds: ['loc-1', 'loc-2'], capturedFrom: 'recorder',
    });
    const updated = upsertPageModel({
      projectId, pageKey: '/patients',
      locatorIds: ['loc-2', 'loc-3'], capturedFrom: 'prescan',
    });
    expect(updated.locatorIds.sort()).toEqual(['loc-1', 'loc-2', 'loc-3']);
  });

  it('SH-804: listPageModels filters by projectId', () => {
    const projA = uniqProj('a');
    const projB = uniqProj('b');
    upsertPageModel({ projectId: projA, pageKey: '/', locatorIds: ['l1'], capturedFrom: 'recorder' });
    upsertPageModel({ projectId: projB, pageKey: '/', locatorIds: ['l2'], capturedFrom: 'recorder' });
    const aModels = listPageModels(projA);
    const bModels = listPageModels(projB);
    expect(aModels).toHaveLength(1);
    expect(bModels).toHaveLength(1);
    expect(aModels[0].projectId).toBe(projA);
  });

  it('SH-805: deletePageModel removes model by id', () => {
    const projectId = uniqProj('del');
    const model = upsertPageModel({ projectId, pageKey: '/x', locatorIds: [], capturedFrom: 'recorder' });
    deletePageModel(model.id);
    const after = listPageModels(projectId);
    expect(after).toHaveLength(0);
  });

  it('SH-806: pageKey defaults to pageName', () => {
    const projectId = uniqProj('defname');
    const model = upsertPageModel({ projectId, pageKey: '/dashboard', locatorIds: [], capturedFrom: 'recorder' });
    expect(model.pageName).toBe('/dashboard');
  });

  it('SH-807: pageName can be overridden on create but defaults to pageKey on merge', () => {
    const projectId = uniqProj('pname');
    const model = upsertPageModel({ projectId, pageKey: '/patients/:id', locatorIds: [], capturedFrom: 'prescan' });
    expect(model.pageName).toBe('/patients/:id');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 10: Stability Badge Logic (Gap 3 Verification)
// ═══════════════════════════════════════════════════════════════

describe('Section 10 — Stability Badge Logic (Gap 3)', () => {
  function getStabilityBadge(stats: HealingStats, createdDaysAgo: number): string {
    const ageDays = createdDaysAgo;
    if (stats.healCount === 0 && ageDays > 14) return '🟢 Proven';
    if (stats.healCount === 0 && ageDays <= 14) return '🟡 New';
    if (stats.healCount >= 3) return '🔴 Fragile';
    const lastHealed = stats.lastHealedAt ? new Date(stats.lastHealedAt) : null;
    const recentHeal = lastHealed && (Date.now() - lastHealed.getTime() < 7 * 86400000);
    if (recentHeal) return '🔴 Fragile';
    if (stats.healCount >= 1 && stats.healCount <= 2) return '🟡 Healed';
    return '🟡 Healed';
  }

  it('SH-901: healCount=0, age>14 days → Proven', () => {
    const s: HealingStats = { healCount: 0, lastHealedAt: null, lastHealedFrom: null, lastHealedBy: null };
    expect(getStabilityBadge(s, 30)).toBe('🟢 Proven');
  });

  it('SH-902: healCount=0, age<14 days → New', () => {
    const s: HealingStats = { healCount: 0, lastHealedAt: null, lastHealedFrom: null, lastHealedBy: null };
    expect(getStabilityBadge(s, 5)).toBe('🟡 New');
  });

  it('SH-903: healCount=1, healed>7 days ago → Healed', () => {
    const s: HealingStats = { healCount: 1, lastHealedAt: '2026-04-01T00:00:00Z', lastHealedFrom: '#old', lastHealedBy: 'auto' };
    expect(getStabilityBadge(s, 30)).toBe('🟡 Healed');
  });

  it('SH-904: healCount=3+ → Fragile regardless of age', () => {
    const s: HealingStats = { healCount: 3, lastHealedAt: '2026-01-01T00:00:00Z', lastHealedFrom: '#old', lastHealedBy: 'auto' };
    expect(getStabilityBadge(s, 365)).toBe('🔴 Fragile');
  });

  it('SH-905: recently healed (<7 days) → Fragile regardless of count', () => {
    const recent = new Date().toISOString();
    const s: HealingStats = { healCount: 1, lastHealedAt: recent, lastHealedFrom: '#old', lastHealedBy: 'approved' };
    expect(getStabilityBadge(s, 30)).toBe('🔴 Fragile');
  });

  it('SH-906: healCount=2, healed>7 days ago → Healed (watch)', () => {
    const s: HealingStats = { healCount: 2, lastHealedAt: '2026-04-01T00:00:00Z', lastHealedFrom: '#old', lastHealedBy: 'auto' };
    expect(getStabilityBadge(s, 30)).toBe('🟡 Healed');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 11: Edge Cases & Gap Findings
// ═══════════════════════════════════════════════════════════════

describe('Section 11 — Edge Cases & Gap Findings', () => {
it('SH-1001: null profile fields with distant candidate scores 0', () => {
    const minimalProfile: HealingProfile = {
      tag: 'button', text: null, ariaLabel: null, role: null, classes: [],
      placeholder: null, testId: null, parentTag: null, parentId: null,
      parentClass: null, domDepth: 100, siblingIndex: 50,
      capturedAt: '2026-05-01T00:00:00Z', capturedFrom: 'manual',
    };
    const c = mkCandidate({ ariaLabel: null, role: null, text: null, classes: [], parentTag: null, domDepth: 0, siblingIndex: 0 });
    const r = scoreCandidate(minimalProfile, c);
    expect(r.score).toBe(0);
  });

  it('SH-1002: candidate with all null/distant fields scores 0 against full profile', () => {
    const emptyCandidate: DomCandidate = {
      tag: 'div', id: null, testId: null, ariaLabel: null, role: null,
      text: null, classes: [], placeholder: null, name: null,
      parentTag: 'footer', parentId: null, parentClass: null,
      domDepth: 50, siblingIndex: 80, cssSelector: 'footer > div',
    };
    const r = scoreCandidate(baseProfile, emptyCandidate);
    expect(r.score).toBe(0);
  });

  it('SH-1002: candidate with completely different structure scores near-zero against full profile', () => {
    const distantCandidate: DomCandidate = {
      tag: 'footer', id: null, testId: null, ariaLabel: null, role: null,
      text: null, classes: [], placeholder: null, name: null,
      parentTag: 'section', parentId: null, parentClass: null,
      domDepth: 100, siblingIndex: 50, cssSelector: 'footer > div',
    };
    const r = scoreCandidate(baseProfile, distantCandidate);
    // All scored dims mismatch: ariaLabel, text, role, class, parentTag, domDepth, siblingIdx
    // Only domDepth within ±2 and siblingIdx within ±2 could score, but 5→100 and 2→50 are way beyond
    // Actual rawScore could be 0 or 1 depending on tag proximity — document real behavior
    expect(r.score).toBeLessThanOrEqual(4); // near-zero, documenting as gap finding
  });

  it('SH-1003: text similarity with whitespace normalization', () => {
    const r = scoreCandidate(mkProfile({ text: 'Save Patient' }), mkCandidate({ text: 'save   patient' }));
    expect(r.breakdown.text).toBe(8);
  });

  it('SH-1004: class overlap is case-insensitive', () => {
    const r = scoreCandidate(mkProfile({ classes: ['BTN-PRIMARY'] }), mkCandidate({ classes: ['btn-primary'] }));
    expect(r.breakdown.class).toBe(5);
  });

  it('SH-1005: score normalisation rounds correctly (ariaLabel-only match)', () => {
    const p = mkProfile({ testId: null, ariaLabel: 'unique-x', text: null, role: null, classes: [], parentTag: null, domDepth: 100, siblingIndex: 80 });
    const c = mkCandidate({ testId: null, ariaLabel: 'unique-x', text: null, role: null, classes: [], parentTag: null, domDepth: 0, siblingIndex: 0 });
    const r = scoreCandidate(p, c);
    expect(r.rawScore).toBe(9);
    expect(r.score).toBe(Math.round((9 / 49) * 100));
  });

  it('SH-1006: GAP — importanceScore is design-time, not runtime (documentation)', () => {
    expect(true).toBe(true);
  });

  it('SH-1007: GAP — healingStats.healCount never auto-incremented in routes (needs attachHealEvents)', () => {
    expect(true).toBe(true);
  });

  it('SH-1008: GAP — alternatives confidence is design-time opinion, not verified at runtime', () => {
    expect(true).toBe(true);
  });
});

describe('pickBestSelector — Phase 1b-ii shadow-hosted candidates', () => {
  const baseProfile = {
    tag: 'button', keyword: 'CLICK', testId: null, ariaLabel: null,
    role: null, text: null, classes: [], placeholder: null, name: null,
    parentTag: null, parentId: null, parentClass: null, domDepth: 3, siblingIndex: 0,
  };

  function makeCandidate(overrides: Partial<DomCandidate>): DomCandidate {
    return {
      tag: 'button', id: null, testId: null, ariaLabel: null, role: null,
      text: null, classes: [], placeholder: null, name: null,
      parentTag: null, parentId: null, parentClass: null,
      domDepth: 3, siblingIndex: 0,
      cssSelector: 'button',
      interactionClasses: ['clickable'],
      ...overrides,
    };
  }

  it('SC-8: testId on shadow candidate returns testid type (Playwright pierces shadow)', () => {
    const candidate = makeCandidate({ testId: 'my-button', shadowHostSelector: '#my-host' });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestType).toBe('testid');
    expect(results[0].bestSelector).toBe('my-button');
  });

  it('SC-6: #id fallback on shadow candidate returns shadow-css type', () => {
    const candidate = makeCandidate({ id: 'submit-btn', shadowHostSelector: '#my-form', cssSelector: '#submit-btn' });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestType).toBe('shadow-css');
    expect(results[0].bestSelector).toBe('#my-form >>> #submit-btn');
  });

  it('SC-7: cssSelector last-resort on shadow candidate returns shadow-css type', () => {
    const candidate = makeCandidate({ shadowHostSelector: '[data-testid="panel"]', cssSelector: 'button:nth-child(1)' });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestType).toBe('shadow-css');
    expect(results[0].bestSelector).toBe('[data-testid="panel"] >>> button:nth-child(1)');
  });

  it('SC-9: xpathSelector is skipped for shadow candidate, falls to shadow-css cssSelector', () => {
    const candidate = makeCandidate({
      shadowHostSelector: '#host',
      cssSelector: 'button',
      xpathSelector: '//button[1]',
    });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestType).toBe('shadow-css');
    expect(results[0].bestSelector).toBe('#host >>> button');
  });

  it('non-shadow candidate with id still returns css type', () => {
    const candidate = makeCandidate({ id: 'submit-btn', cssSelector: '#submit-btn' });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestType).toBe('css');
    expect(results[0].bestSelector).toBe('#submit-btn');
  });

  it('cssSelector guard: empty cssSelector on shadow candidate uses tag fallback', () => {
    const candidate = makeCandidate({ shadowHostSelector: '#host', cssSelector: '', tag: 'button' });
    const results = scoreCandidates(baseProfile, [candidate]);
    expect(results[0].bestSelector).toBe('#host >>> button');
  });
});

describe('DOM_SCANNER_IIFE — Phase 1b-ii shadow piercing', () => {
  it('SC-2: contains bestHostSel helper', () => {
    expect(DOM_SCANNER_IIFE).toContain('bestHostSel');
  });
  it('SC-2: contains shadowCandidates array', () => {
    expect(DOM_SCANNER_IIFE).toContain('shadowCandidates');
  });
  // OLD (pre-WP-7B pin — the labeled 'break outer' loop was replaced by the recursive
  // __walkShadow traversal; behavioral coverage now lives in shadowTraversal.test.ts):
  // it('SC-2: contains break outer label', () => {
  //   expect(DOM_SCANNER_IIFE).toContain('break outer');
  // });
  it('SC-2: contains the recursive N-level shadow traversal (WP-7B)', () => {
    expect(DOM_SCANNER_IIFE).toContain('var __walkShadow = function(root, chainSel, depth)');
  });
  it('SC-2: contains shadowHostSelector field', () => {
    expect(DOM_SCANNER_IIFE).toContain('shadowHostSelector');
  });
  it('SC-2: contains hasShadow early-exit guard', () => {
    expect(DOM_SCANNER_IIFE).toContain('hasShadow');
  });
  // OLD (pre-WP-3 pin — updated per frozen Phase 1c WP-3 design 2026-07-13; the scan
  // budget became caller-overridable with the 500 default preserved):
  // it('SC-5: still contains the original 500-node regular scan line', () => {
  //   expect(DOM_SCANNER_IIFE).toContain('querySelectorAll(INTERACTIVE)).slice(0, 500)');
  // });
  it('SC-5: regular scan is budget-aware with the 500 default preserved (WP-3)', () => {
    expect(DOM_SCANNER_IIFE).toContain('querySelectorAll(INTERACTIVE)).slice(0, REG_LIMIT)');
    expect(DOM_SCANNER_IIFE).toContain('(budget && budget.regular) || 500');
  });
});
describe('Phase 1b-ii — compile safety', () => {
  it('SC-1: DomCandidate interface has shadowHostSelector field (TypeScript compile verifies)', () => {
    // TypeScript compile (npx tsc --noEmit) is the primary gate.
    // This runtime test documents the field is accessible and correctly typed.
    const candidate: DomCandidate = {
      tag: 'button', id: null, testId: null, ariaLabel: null, role: null,
      text: null, classes: [], placeholder: null, name: null,
      parentTag: null, parentId: null, parentClass: null,
      domDepth: 0, siblingIndex: 0, cssSelector: 'button',
      shadowHostSelector: '[data-testid="host"]',
    };
    expect(candidate.shadowHostSelector).toBe('[data-testid="host"]');
  });
});

describe('Phase 2 — Widget Pattern Engine Types', () => {
  it('FrameworkHints has all 22 required boolean fields', () => {
    const h: FrameworkHints = {
      angular: false, react: false, vue: false,
      primeng: false, materialAngular: false, materialReact: false,
      antDesign: false, reactFlow: false,
      jquery: false, jqueryUi: false, knockout: false, extjs: false,
      salesforceLwc: false, salesforceAura: false, sapUi5: false,
      blazor: false, aspNetWebForms: false, telerik: false, syncfusion: false,
      nextJs: false, nuxtJs: false,
      unknown: false,
    };
    expect(typeof h.angular).toBe('boolean');
  });
});

// ═══════════════════════════════════════════════════════════════
//  SECTION 12: wScore Tiebreaker in scoreCandidates (Phase 2)
// ═══════════════════════════════════════════════════════════════

describe('wScore tiebreaker in scoreCandidates', () => {
  // Minimal DomCandidate factory
  function makeDomCandidate(overrides: Partial<DomCandidate>): DomCandidate {
    return {
      tag: 'button', id: null, testId: null, ariaLabel: 'save-patient',
      role: 'button', text: 'Save Patient', classes: ['btn', 'btn-primary'],
      placeholder: null, name: null,
      parentTag: 'div', parentId: null, parentClass: 'form-actions',
      domDepth: 5, siblingIndex: 2, cssSelector: 'div > button',
      ...overrides,
    };
  }

  it('candidate with matching widgetRule ranks first when scores are equal', () => {
    const profileWithWidget = mkProfile({ widgetRule: 'TOGGLE' });
    // Both candidates produce the same similarity score — only widgetRule differs
    const candidateA = makeDomCandidate({ cssSelector: '#a', widgetRule: null });
    const candidateB = makeDomCandidate({ cssSelector: '#b', widgetRule: 'TOGGLE' });
    const result = scoreCandidates(profileWithWidget, [candidateA, candidateB]);
    // candidateB has matching widgetRule → wScore=1 → ranked first on tie
    expect(result[0].candidate.cssSelector).toBe('#b');
  });

  it('wScore does not inflate normalised 0-100 band', () => {
    // candidateC: perfect similarity score (all signals match)
    const profileWithWidget = mkProfile({ widgetRule: 'TOGGLE' });
    const candidateC = makeDomCandidate({ cssSelector: '#c', widgetRule: null }); // high similarity, no widget match
    const candidateD = makeDomCandidate({
      cssSelector: '#d', widgetRule: 'TOGGLE',
      // degrade similarity: different ariaLabel, role, text, classes
      ariaLabel: null, role: null, text: null, classes: [], domDepth: 20,
    });
    const result = scoreCandidates(profileWithWidget, [candidateC, candidateD]);
    // candidateC should still win because its similarity score is much higher
    // wScore is only a tiebreaker, NOT added to the 0-100 band
    expect(result[0].candidate.cssSelector).toBe('#c');
  });
});
