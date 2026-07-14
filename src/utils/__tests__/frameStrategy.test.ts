/**
 * frameStrategy.test.ts — Phase 1c WP-8 (G-8)
 *
 * FrameStrategy is the resolver's frame-scoped T3 healer — HealingStrategy scoped to
 * a frame, reusing the same scanner (DOM_SCAN_SCRIPT), the same scoreCandidates, and
 * the same threshold. WP-8 is orchestration only; these tests prove it is ADDITIVE:
 *
 *   FR-1xx  canHandle gating (frame context + profile)
 *   FR-2xx  recover: frame-scoped scan → frame-scoped locator; failure isolation
 *   FR-3xx  registry: inserted at priority 90, existing order preserved
 *   FR-4xx  additivity qualification: frame step → FrameStrategy; non-frame → unchanged
 */
import { describe, it, expect } from 'vitest';
import {
  FrameStrategy,
  HealingStrategy,
  PipelineRetryStrategy,
  RECOVERY_STRATEGIES,
} from '../recoveryStrategies';
import type { CoordinatorContext } from '../recoveryStrategies';
import type { HealingProfile } from '../healingEngine';

// A profile + candidate that match on every dimension → score 94 (>= T3_AUTO_THRESHOLD 75),
// so recover() takes the success branch. (The scorer sums matched-dimension weights over a
// fixed MAX_SCORE, so a partial match sits below the gate — verified via the real scorer.)
const profile: HealingProfile = {
  tag: 'input', text: 'Submit now', ariaLabel: 'Submit', placeholder: 'Enter',
  name: 'email', id: 'x', testId: 'submit-btn', classes: ['btn'],
  parentTag: 'div', parentId: 'f', parentClass: 'f', domDepth: 5, siblingIndex: 1, role: 'button',
} as unknown as HealingProfile;

const strongCandidate = {
  tag: 'input', id: 'x', testId: 'submit-btn', ariaLabel: 'Submit', role: 'button',
  text: 'Submit now', classes: ['btn'], placeholder: 'Enter', name: 'email',
  parentTag: 'div', parentId: 'f', parentClass: 'f', domDepth: 5, siblingIndex: 1,
  cssSelector: '#x', interactionClasses: ['fillable', 'clickable'],
};

// ── Mock Playwright page ──────────────────────────────────────────────────────
// Records how a locator was built so tests can assert frame-scoping.
type MockOpts = { candidates?: any[]; noHandle?: boolean; noContentFrame?: boolean; evalThrows?: boolean };
function mockPage(opts: MockOpts = {}) {
  const built: any = { frameLocatorCalls: [], pageLocator: null, frameLocator: null };
  const targetFrame = {
    evaluate: async () => {
      if (opts.evalThrows) throw new Error('evaluate boom');
      return opts.candidates ?? [];
    },
    $: async (_sel: string) => (opts.noHandle ? null : handle),
    contentFrame: async () => (opts.noContentFrame ? null : targetFrame),
  };
  const handle = { contentFrame: async () => (opts.noContentFrame ? null : targetFrame) };
  const mainFrame = { $: async (_sel: string) => (opts.noHandle ? null : handle) };
  const frameLocatorObj: any = {
    frameLocator: (s: string) => { built.frameLocatorCalls.push(s); return frameLocatorObj; },
    locator: (s: string) => { built.frameLocator = s; return { __via: 'frameLocator', selector: s }; },
  };
  const page: any = {
    mainFrame: () => mainFrame,
    frameLocator: (s: string) => { built.frameLocatorCalls.push(s); return frameLocatorObj; },
    locator: (s: string) => { built.pageLocator = s; return { __via: 'page', selector: s }; },
  };
  return { page, built };
}

function ctxWith(page: any, opts: { frame?: string | null; profile?: any } = {}): CoordinatorContext {
  return {
    page,
    step: { id: 's1', keyword: 'CLICK', frameContext: opts.frame ?? null } as any,
    locatorRecord: {
      id: 'loc1', selector: '#stale', selectorType: 'css',
      healingProfile: 'profile' in opts ? opts.profile : profile,
    } as any,
    policy: {} as any,
  };
}

const NEEDS_HEALING = { status: 'NEEDS_HEALING' } as any;

// ── FR-1xx: canHandle ─────────────────────────────────────────────────────────

describe('FR-1xx FrameStrategy.canHandle', () => {
  it('FR-101: true when a healing profile AND a frame context exist', () => {
    const { page } = mockPage();
    expect(FrameStrategy.canHandle(NEEDS_HEALING, ctxWith(page, { frame: '#pay' }))).toBe(true);
  });

  it('FR-102: false when there is no frame context (main-frame step)', () => {
    const { page } = mockPage();
    expect(FrameStrategy.canHandle(NEEDS_HEALING, ctxWith(page, { frame: null }))).toBe(false);
  });

  it('FR-103: false when there is no healing profile', () => {
    const { page } = mockPage();
    expect(FrameStrategy.canHandle(NEEDS_HEALING, ctxWith(page, { frame: '#pay', profile: undefined }))).toBe(false);
  });

  it('FR-104: whitespace-only / empty frame context canonicalizes to null → false', () => {
    const { page } = mockPage();
    expect(FrameStrategy.canHandle(NEEDS_HEALING, ctxWith(page, { frame: '   ' }))).toBe(false);
  });
});

// ── FR-2xx: recover ───────────────────────────────────────────────────────────

describe('FR-2xx FrameStrategy.recover', () => {
  it('FR-201: scans the frame and returns a FRAME-SCOPED locator on a good score', async () => {
    const { page, built } = mockPage({ candidates: [strongCandidate] });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctxWith(page, { frame: '#pay' }));
    expect(res.recovered).toBe(true);
    expect((res.locator as any).__via).toBe('frameLocator');   // NOT page.locator → frame-scoped
    expect(built.frameLocatorCalls).toContain('#pay');
    expect(res.strategy).toBe('FrameStrategy');
  });

  it('FR-202: nested frame chain descends each hop and scopes to the full chain', async () => {
    const { page, built } = mockPage({ candidates: [strongCandidate] });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctxWith(page, { frame: '#outer >> #inner' }));
    expect(res.recovered).toBe(true);
    expect(built.frameLocatorCalls).toEqual(['#outer', '#inner']);
  });

  it('FR-203: unresolvable frame → recovered:false (failure isolation, no throw)', async () => {
    const { page } = mockPage({ noHandle: true });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctxWith(page, { frame: '#pay' }));
    expect(res.recovered).toBe(false);
    expect(res.explanation).toMatch(/not resolvable/);
  });

  it('FR-204: frame DOM scan throwing → recovered:false (isolated)', async () => {
    const { page } = mockPage({ evalThrows: true });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctxWith(page, { frame: '#pay' }));
    expect(res.recovered).toBe(false);
    expect(res.explanation).toMatch(/scan failed/);
  });

  it('FR-205: below-threshold best candidate → recovered:false', async () => {
    // A candidate that shares almost nothing with the profile scores low.
    const weak = { ...strongCandidate, testId: null, tag: 'span', classes: [], interactionClasses: ['clickable'] };
    const { page } = mockPage({ candidates: [weak] });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctxWith(page, { frame: '#pay' }));
    expect(res.recovered).toBe(false);
    expect(res.explanation).toMatch(/below threshold/);
  });
});

// ── FR-3xx: registry ──────────────────────────────────────────────────────────

describe('FR-3xx registry integration', () => {
  it('FR-301: FrameStrategy priority is 90 (between Retry 100 and Healing 80)', () => {
    expect(FrameStrategy.priority).toBe(90);
    expect(PipelineRetryStrategy.priority).toBe(100);
    expect(HealingStrategy.priority).toBe(80);
  });

  it('FR-302: registry contains all three in descending priority order (existing order preserved)', () => {
    expect(RECOVERY_STRATEGIES.map(s => s.name)).toEqual([
      'PipelineRetryStrategy', 'FrameStrategy', 'HealingStrategy',
    ]);
    const prios = RECOVERY_STRATEGIES.map(s => s.priority);
    expect([...prios]).toEqual([...prios].sort((a, b) => b - a)); // already descending
  });
});

// ── FR-4xx: additivity qualification ──────────────────────────────────────────
// Mirrors the coordinator's own selection (filter canHandle, sort by priority).

function applicableFor(ctx: CoordinatorContext): string[] {
  return RECOVERY_STRATEGIES
    .filter(s => s.canHandle(NEEDS_HEALING, ctx))
    .sort((a, b) => b.priority - a.priority)
    .map(s => s.name);
}

describe('FR-4xx additivity — frame vs non-frame selection', () => {
  it('FR-401: a FRAME step puts FrameStrategy first, HealingStrategy still available as fallback', () => {
    const { page } = mockPage();
    expect(applicableFor(ctxWith(page, { frame: '#pay' }))).toEqual([
      'PipelineRetryStrategy', 'FrameStrategy', 'HealingStrategy',
    ]);
  });

  it('FR-402: a NON-frame step selects exactly the pre-WP-8 set (FrameStrategy absent → unchanged)', () => {
    const { page } = mockPage();
    expect(applicableFor(ctxWith(page, { frame: null }))).toEqual([
      'PipelineRetryStrategy', 'HealingStrategy',
    ]);
  });

  it('FR-403: FrameStrategy failure does not remove HealingStrategy from the fallback chain', async () => {
    // For a frame step where the frame is unresolvable, FrameStrategy returns recovered:false;
    // the coordinator (which try/catches and continues) would then reach HealingStrategy.
    const { page } = mockPage({ noHandle: true });
    const ctx = ctxWith(page, { frame: '#pay' });
    const res = await FrameStrategy.recover(NEEDS_HEALING, ctx);
    expect(res.recovered).toBe(false);
    expect(applicableFor(ctx)).toContain('HealingStrategy'); // fallback still present
  });
});
