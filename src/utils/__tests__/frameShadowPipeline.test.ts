/**
 * frameShadowPipeline.test.ts — Phase 1c WP-5 (G-3)
 *
 * INTEGRATION + QUALIFICATION: shadow + iframe composition. WP-5 introduces no
 * new algorithm — it proves the capabilities from WP-3 (frame-aware scan +
 * frameChain) and Phase 1b-ii (shadowHostSelector) compose correctly through
 * the WHOLE pipeline using the real exported functions:
 *
 *   scan candidate ({frameChain, shadowHostSelector})
 *     → scoreCandidates (public entry; drives pickBestSelector)
 *     → LocatorAlternative write-back (frameChain canonicalized at boundary)
 *     → JSON persist → reload
 *     → buildLocatorExpr (executable locator combining frameLocator + shadow chain)
 *     → persist again → semantically identical
 *
 * Validation points (approver, WP-5):
 *   PL-1xx  frameChain preserved end-to-end
 *   PL-2xx  shadowHostSelector preserved end-to-end (as shadow-css selector)
 *   PL-3xx  combined frame+shadow executes to a correct locator
 *   PL-4xx  non-frame / non-shadow byte-compatible (regression)
 *   PL-5xx  full round-trip persistence idempotency (discover→persist→reload→
 *           promote→execute→persist again → no semantic change)
 */
import { describe, it, expect } from 'vitest';
import { scoreCandidates, canonicalizeFrameChain } from '../healingEngine';
import type { DomCandidate, HealingProfile } from '../healingEngine';
import { buildLocatorExpr } from '../codegenGenerator';

// A profile that scores an #id-based candidate (testId null so the id dimension is awarded).
const profile: HealingProfile = {
  tag: 'button', text: null, ariaLabel: null, placeholder: null,
  name: null, id: 'submit', testId: null, classes: ['btn'],
  parentTag: 'div', parentId: null, parentClass: null, domDepth: 4, siblingIndex: 0,
} as unknown as HealingProfile;

// A scan candidate as __scanAllFrames would emit for a shadow-hosted element inside
// an iframe: the IIFE sets shadowHostSelector; __scanAllFrames tags frameChain.
// No testId/ariaLabel/placeholder → pickBestSelector routes through the id→shadow-css branch.
function frameShadowCandidate(extra: Partial<DomCandidate> = {}): DomCandidate {
  return {
    tag: 'button', id: 'submit', testId: null, ariaLabel: null, role: null,
    text: null, classes: ['btn'], placeholder: null, name: null,
    parentTag: 'div', parentId: null, parentClass: null, domDepth: 4, siblingIndex: 0,
    cssSelector: 'div > button:nth-child(1)',
    xpathSelector: null,
    shadowHostSelector: 'my-widget',
    frameChain: '#pay',
    interactionClasses: ['clickable'],
    ...extra,
  } as DomCandidate;
}

// Simulate the healing.routes persistence boundary (T2/T3 write-back build of a
// LocatorAlternative from the winning ScoredCandidate). Kept in lock-step with the
// route code: selector/type from pickBestSelector output, frameChain canonicalized.
function toAlternative(best: ReturnType<typeof scoreCandidates>[number]) {
  const fc = best.candidate.frameChain !== undefined
    ? canonicalizeFrameChain(best.candidate.frameChain)
    : undefined;
  return {
    selector: best.bestSelector,
    selectorType: best.bestType,
    confidence: best.score,
    ...(fc !== undefined ? { frameChain: fc } : {}),
  };
}

// ── PL-1xx: frameChain preserved end-to-end ───────────────────────────────────

describe('PL-1xx frameChain preserved through the pipeline', () => {
  it('PL-101: scoring preserves frameChain on the ranked candidate', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate()], 'CLICK')[0];
    expect(best.candidate.frameChain).toBe('#pay');
  });

  it('PL-102: write-back carries the canonicalized frameChain onto the alternative', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate({ frameChain: '#pay  >>  #card' })], 'CLICK')[0];
    const alt = toAlternative(best);
    expect(alt.frameChain).toBe('#pay >> #card');
  });

  it('PL-103: frameChain is NOT embedded in the selector (Frame Context Invariant)', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate()], 'CLICK')[0];
    // The frame path lives only in frameChain; the selector may legitimately carry the
    // shadow separator ' >>> ' but must never contain the frame path or frameLocator.
    expect(best.bestSelector).not.toContain('#pay');
    expect(best.bestSelector).not.toContain('frameLocator');
    expect(best.bestSelector).toBe('my-widget >>> #submit'); // shadow-only in the selector
  });
});

// ── PL-2xx: shadowHostSelector preserved end-to-end ───────────────────────────

describe('PL-2xx shadowHostSelector preserved as shadow-css', () => {
  it('PL-201: pickBestSelector (via scoreCandidates) wraps the shadow host → shadow-css', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate()], 'CLICK')[0];
    expect(best.bestType).toBe('shadow-css');
    expect(best.bestSelector).toBe('my-widget >>> #submit');
  });

  it('PL-202: the shadow-css selector survives JSON persist → reload unchanged', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate()], 'CLICK')[0];
    const alt = toAlternative(best);
    const reloaded = JSON.parse(JSON.stringify(alt));
    expect(reloaded.selector).toBe('my-widget >>> #submit');
    expect(reloaded.selectorType).toBe('shadow-css');
  });
});

// ── PL-3xx: combined frame+shadow executes correctly ──────────────────────────

describe('PL-3xx combined frame+shadow → executable locator', () => {
  it('PL-301: single frame + shadow composes frameLocator + chained shadow locators', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate()], 'CLICK')[0];
    const alt = toAlternative(best);
    const expr = buildLocatorExpr(alt.selectorType, alt.selector, alt.frameChain);
    expect(expr).toBe(`page.frameLocator("#pay").locator("my-widget").locator("#submit")`);
  });

  it('PL-302: nested frame + shadow composes the full chain in order', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate({ frameChain: '#outer >> #inner' })], 'CLICK')[0];
    const alt = toAlternative(best);
    const expr = buildLocatorExpr(alt.selectorType, alt.selector, alt.frameChain);
    expect(expr).toBe(`page.frameLocator("#outer").frameLocator("#inner").locator("my-widget").locator("#submit")`);
  });

  it('PL-303: frame WITHOUT shadow → frameLocator + plain locator (shadow branch not taken)', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate({ shadowHostSelector: null })], 'CLICK')[0];
    const alt = toAlternative(best);
    expect(alt.selectorType).toBe('css');
    expect(buildLocatorExpr(alt.selectorType, alt.selector, alt.frameChain))
      .toBe(`page.frameLocator("#pay").locator("#submit")`);
  });

  it('PL-304: shadow WITHOUT frame → shadow-css at page root', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate({ frameChain: null })], 'CLICK')[0];
    const alt = toAlternative(best);
    expect(alt.frameChain).toBeNull();
    expect(buildLocatorExpr(alt.selectorType, alt.selector, alt.frameChain))
      .toBe(`page.locator("my-widget").locator("#submit")`);
  });
});

// ── PL-4xx: regression — non-frame / non-shadow byte-compatible ───────────────

describe('PL-4xx non-frame non-shadow remains byte-compatible', () => {
  it('PL-401: plain candidate (no frameChain field, no shadow) → css, page-root locator', () => {
    const plain = frameShadowCandidate();
    delete (plain as any).frameChain;
    (plain as any).shadowHostSelector = null;
    const best = scoreCandidates(profile, [plain], 'CLICK')[0];
    const alt = toAlternative(best);
    expect(alt.selectorType).toBe('css');
    expect(alt.selector).toBe('#submit');
    // Field ABSENT (not null) → not persisted; distinguishes pre-WP-3 candidates
    expect('frameChain' in alt).toBe(false);
    expect(buildLocatorExpr(alt.selectorType, alt.selector)).toBe(`page.locator("#submit")`);
  });

  it('PL-402: scoring is identical whether frameChain is absent, null, or set', () => {
    const a = scoreCandidates(profile, [(() => { const c = frameShadowCandidate({ shadowHostSelector: null }); delete (c as any).frameChain; return c; })()], 'CLICK')[0];
    const b = scoreCandidates(profile, [frameShadowCandidate({ shadowHostSelector: null, frameChain: null })], 'CLICK')[0];
    const c = scoreCandidates(profile, [frameShadowCandidate({ shadowHostSelector: null, frameChain: '#pay' })], 'CLICK')[0];
    expect(b.score).toBe(a.score);
    expect(c.score).toBe(a.score);
    expect(c.breakdown).toEqual(a.breakdown);
  });
});

// ── PL-5xx: full round-trip persistence idempotency (approver guard) ──────────

describe('PL-5xx full lifecycle round-trip is semantically stable', () => {
  it('PL-501: discover → persist → reload → promote → execute → persist again → identical', () => {
    // Discover
    const best = scoreCandidates(profile, [frameShadowCandidate({ frameChain: '#pay  >>  #card' })], 'CLICK')[0];
    // Persist (write-back build) → reload
    const alt1 = toAlternative(best);
    const reloaded = JSON.parse(JSON.stringify(alt1));
    // Promote → execute (build the executable locator from the reloaded alt)
    const expr1 = buildLocatorExpr(reloaded.selectorType, reloaded.selector, reloaded.frameChain);
    // Persist again (re-canonicalize at the boundary, as a re-heal would)
    const alt2 = { ...reloaded, frameChain: canonicalizeFrameChain(reloaded.frameChain) };
    const expr2 = buildLocatorExpr(alt2.selectorType, alt2.selector, alt2.frameChain);
    // No semantic change across the second persist
    expect(alt2).toEqual(alt1);
    expect(expr2).toBe(expr1);
    expect(expr1).toBe(`page.frameLocator("#pay").frameLocator("#card").locator("my-widget").locator("#submit")`);
  });

  it('PL-502: main-frame light-DOM alternative round-trips with frameChain null, stable', () => {
    const best = scoreCandidates(profile, [frameShadowCandidate({ shadowHostSelector: null, frameChain: null })], 'CLICK')[0];
    const alt1 = toAlternative(best);
    const alt2 = { ...JSON.parse(JSON.stringify(alt1)), frameChain: canonicalizeFrameChain(alt1.frameChain ?? null) };
    expect(alt2).toEqual(alt1);
    expect(buildLocatorExpr(alt2.selectorType, alt2.selector, alt2.frameChain)).toBe(`page.locator("#submit")`);
  });
});
